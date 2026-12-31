import array, ctypes, json, signal, sys, time, uuid

class GUID(ctypes.Structure):
    _fields_ = [('Data1', ctypes.c_uint32), ('Data2', ctypes.c_uint16), ('Data3', ctypes.c_uint16), ('Data4', ctypes.c_ubyte * 8)]

def _guid(s):
    u = uuid.UUID(s)
    return GUID(u.time_low, u.time_mid, u.time_hi_version, (ctypes.c_ubyte * 8)(*u.bytes[8:]))

class WAVEFORMATEX(ctypes.Structure):
    _pack_ = 1
    _fields_ = [
        ('wFormatTag', ctypes.c_uint16), ('nChannels', ctypes.c_uint16),
        ('nSamplesPerSec', ctypes.c_uint32), ('nAvgBytesPerSec', ctypes.c_uint32),
        ('nBlockAlign', ctypes.c_uint16), ('wBitsPerSample', ctypes.c_uint16), ('cbSize', ctypes.c_uint16),
    ]

class WAVEFORMATEXTENSIBLE(ctypes.Structure):
    _pack_ = 1
    _fields_ = [('Format', WAVEFORMATEX), ('wValidBitsPerSample', ctypes.c_uint16), ('dwChannelMask', ctypes.c_uint32), ('SubFormat', GUID)]

def convert_pcm_to_s16le_48k_stereo(raw_bytes, num_frames, sr, ch, bits, is_float):
    if num_frames <= 0 or ch <= 0 or not raw_bytes:
        return b''
    if is_float and bits == 32:
        src = array.array('f')
        src.frombytes(raw_bytes[:num_frames * ch * 4])
        if sys.byteorder != 'little': src.byteswap()
        scale = 32767.0
    elif bits == 32:
        src = array.array('i')
        src.frombytes(raw_bytes[:num_frames * ch * 4])
        if sys.byteorder != 'little': src.byteswap()
        scale = 1.0 / 65536.0
    elif bits == 16:
        src = array.array('h')
        src.frombytes(raw_bytes[:num_frames * ch * 2])
        if sys.byteorder != 'little': src.byteswap()
        scale = 1.0
    else:
        return b'\x00' * (max(1, int(round(num_frames * 48000 / max(1, sr)))) * 4)

    out_frames = num_frames if sr == 48000 else max(1, int(round(num_frames * 48000.0 / sr)))
    out = array.array('h', [0]) * (out_frames * 2)
    c1 = 0 if ch == 1 else 1
    if sr == 48000:
        if scale == 1.0:
            for i in range(num_frames):
                base = i * ch
                out[i * 2] = src[base]
                out[i * 2 + 1] = src[base + c1]
        elif is_float:
            for i in range(num_frames):
                base = i * ch
                out[i * 2] = int(max(-1.0, min(1.0, src[base])) * scale)
                out[i * 2 + 1] = int(max(-1.0, min(1.0, src[base + c1])) * scale)
        else:
            for i in range(num_frames):
                base = i * ch
                out[i * 2] = max(-32767, min(32767, int(src[base] * scale)))
                out[i * 2 + 1] = max(-32767, min(32767, int(src[base + c1] * scale)))
    else:
        step = sr / 48000.0
        last = num_frames - 1
        for i in range(out_frames):
            pos = i * step
            idx = int(pos)
            frac = pos - idx
            i0 = last if idx >= last else idx
            i1 = last if i0 >= last else i0 + 1
            b0, b1 = i0 * ch, i1 * ch
            lv = src[b0] * (1.0 - frac) + src[b1] * frac
            rv = src[b0 + c1] * (1.0 - frac) + src[b1 + c1] * frac
            if is_float:
                lv = max(-1.0, min(1.0, lv)) * scale
                rv = max(-1.0, min(1.0, rv)) * scale
            elif scale != 1.0:
                lv *= scale
                rv *= scale
            out[i * 2] = int(max(-32767, min(32767, lv)))
            out[i * 2 + 1] = int(max(-32767, min(32767, rv)))
    if sys.byteorder != 'little': out.byteswap()
    return out.tobytes()

def _com_fn(ptr, index, restype, *argtypes):
    vtbl = ctypes.cast(ptr, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p)))[0]
    return ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *argtypes)(vtbl[index])

def _release(ptr):
    if ptr and ptr.value:
        try: _com_fn(ptr, 2, ctypes.c_ulong)(ptr)
        except Exception: pass

def run_wasapi_loopback(probe_only=False):
    if not sys.platform.startswith('win'):
        if probe_only: print(json.dumps({'ok': False, 'error': 'win32_only'}))
        return 1
    ole32 = ctypes.windll.ole32
    ole32.CoInitializeEx.argtypes, ole32.CoInitializeEx.restype = [ctypes.c_void_p, ctypes.c_uint32], ctypes.c_long
    ole32.CoCreateInstance.argtypes = [ctypes.POINTER(GUID), ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p)]
    ole32.CoCreateInstance.restype = ctypes.c_long
    ole32.CoTaskMemFree.argtypes = [ctypes.c_void_p]

    hr = ole32.CoInitializeEx(None, 0)
    if hr < 0 and (hr & 0xFFFFFFFF) != 0x80010106:
        if probe_only: print(json.dumps({'ok': False, 'error': f'CoInitializeEx failed: {hr:#x}'}))
        return 1

    enum, dev, client, cap = ctypes.c_void_p(), ctypes.c_void_p(), ctypes.c_void_p(), ctypes.c_void_p()
    fmt_ptr = ctypes.c_void_p()
    try:
        clsid_enum = _guid('BCDE0395-E52F-467C-8E3D-C4579291692E')
        iid_enum = _guid('A95664D2-9614-4F35-A746-DE8DB63617E6')
        iid_client = _guid('1CB9AD4C-DBFA-4C32-B178-C2F568A703B2')
        iid_cap = _guid('C8ADBD64-E71E-48A0-A4DE-185C395CD317')
        sub_float = _guid('00000003-0000-0010-8000-00AA00389B71')

        hr = ole32.CoCreateInstance(ctypes.byref(clsid_enum), None, 23, ctypes.byref(iid_enum), ctypes.byref(enum))
        if hr < 0: raise RuntimeError(f'CoCreateInstance {hr:#x}')
        hr = _com_fn(enum, 4, ctypes.c_long, ctypes.c_uint32, ctypes.c_uint32, ctypes.POINTER(ctypes.c_void_p))(enum, 0, 0, ctypes.byref(dev))
        if hr < 0: raise RuntimeError(f'GetDefaultAudioEndpoint {hr:#x}')
        hr = _com_fn(dev, 3, ctypes.c_long, ctypes.POINTER(GUID), ctypes.c_uint32, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p))(dev, ctypes.byref(iid_client), 23, None, ctypes.byref(client))
        if hr < 0: raise RuntimeError(f'Activate IAudioClient {hr:#x}')
        hr = _com_fn(client, 8, ctypes.c_long, ctypes.POINTER(ctypes.c_void_p))(client, ctypes.byref(fmt_ptr))
        if hr < 0: raise RuntimeError(f'GetMixFormat {hr:#x}')

        wf = ctypes.cast(fmt_ptr, ctypes.POINTER(WAVEFORMATEX)).contents
        sr, ch, bits, tag = int(wf.nSamplesPerSec), int(wf.nChannels), int(wf.wBitsPerSample), int(wf.wFormatTag)
        is_float = tag == 3
        if tag == 0xFFFE:
            wfe = ctypes.cast(fmt_ptr, ctypes.POINTER(WAVEFORMATEXTENSIBLE)).contents
            is_float = bytes(wfe.SubFormat) == bytes(sub_float)

        if probe_only:
            print(json.dumps({'ok': True, 'backend': 'wasapi-loopback', 'sampleRate': sr, 'channels': ch, 'bits': bits, 'isFloat': is_float}))
            return 0

        hr = _com_fn(client, 3, ctypes.c_long, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_int64, ctypes.c_int64, ctypes.c_void_p, ctypes.c_void_p)(client, 0, 0x00020000, 400000, 0, fmt_ptr, None)
        if hr < 0: raise RuntimeError(f'Initialize {hr:#x}')
        hr = _com_fn(client, 14, ctypes.c_long, ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p))(client, ctypes.byref(iid_cap), ctypes.byref(cap))
        if hr < 0: raise RuntimeError(f'GetService {hr:#x}')
        hr = _com_fn(client, 10, ctypes.c_long)(client)
        if hr < 0: raise RuntimeError(f'Start {hr:#x}')

        get_next = _com_fn(cap, 5, ctypes.c_long, ctypes.POINTER(ctypes.c_uint32))
        get_buf = _com_fn(cap, 3, ctypes.c_long, ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_uint32), ctypes.POINTER(ctypes.c_uint32), ctypes.POINTER(ctypes.c_uint64), ctypes.POINTER(ctypes.c_uint64))
        rel_buf = _com_fn(cap, 4, ctypes.c_long, ctypes.c_uint32)
        stop_fn = _com_fn(client, 11, ctypes.c_long)

        pkt_len, n_frames, flags = ctypes.c_uint32(), ctypes.c_uint32(), ctypes.c_uint32()
        data_ptr = ctypes.c_void_p()
        dpos, qpc = ctypes.c_uint64(), ctypes.c_uint64()
        running = [True]
        signal.signal(signal.SIGTERM, lambda *_: running.__setitem__(0, False))
        signal.signal(signal.SIGINT, lambda *_: running.__setitem__(0, False))
        out_io = sys.stdout.buffer
        frame_bytes = ch * (bits // 8)
        try:
            while running[0]:
                if get_next(cap, ctypes.byref(pkt_len)) < 0: break
                if pkt_len.value == 0:
                    time.sleep(0.008)
                    continue
                while running[0] and pkt_len.value > 0:
                    if get_buf(cap, ctypes.byref(data_ptr), ctypes.byref(n_frames), ctypes.byref(flags), ctypes.byref(dpos), ctypes.byref(qpc)) < 0:
                        running[0] = False; break
                    nf = int(n_frames.value)
                    if nf > 0:
                        if flags.value & 0x2:
                            out_nf = nf if sr == 48000 else max(1, int(round(nf * 48000.0 / sr)))
                            pcm = b'\x00' * (out_nf * 4)
                        else:
                            raw = ctypes.string_at(data_ptr.value, nf * frame_bytes)
                            pcm = convert_pcm_to_s16le_48k_stereo(raw, nf, sr, ch, bits, is_float)
                        if pcm:
                            out_io.write(pcm); out_io.flush()
                    rel_buf(cap, nf)
                    if get_next(cap, ctypes.byref(pkt_len)) < 0:
                        running[0] = False; break
        except (BrokenPipeError, KeyboardInterrupt):
            pass
        finally:
            try: stop_fn(client)
            except Exception: pass
        return 0
    except Exception as exc:
        if probe_only: print(json.dumps({'ok': False, 'error': str(exc)}))
        return 1
    finally:
        if fmt_ptr.value: ole32.CoTaskMemFree(fmt_ptr)
        _release(cap); _release(client); _release(dev); _release(enum)
        ole32.CoUninitialize()

if __name__ == '__main__':
    sys.exit(run_wasapi_loopback('--probe' in sys.argv))
