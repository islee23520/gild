import base64, concurrent.futures, json, os, re, shutil, subprocess, sys
from datetime import datetime, timezone

_METRICS_PY = """import ctypes,json,os,platform,shutil,socket,subprocess,sys,time
def _fbin(names):
 for n in names:
  p=shutil.which(n)
  if p: return p
 h=os.path.expanduser('~')
 dirs=[os.path.join(h,'.local','bin'),'/opt/homebrew/bin','/usr/local/bin']
 if sys.platform=='win32':
  la=os.environ.get('LOCALAPPDATA','')
  if la: dirs+=[os.path.join(la,'Mole'),os.path.join(la,'Programs','herdr-core')]
  dirs.append(r'C:\\Program Files\\Tailscale')
 elif sys.platform=='darwin': dirs.append('/Applications/Tailscale.app/Contents/MacOS')
 for b in dirs:
  for n in names:
   c=os.path.join(b,n)
   if os.path.isfile(c) and (sys.platform=='win32' or os.access(c,os.X_OK)): return c
def _ts_ip():
 b=_fbin(('tailscale.exe','tailscale') if sys.platform=='win32' else ('tailscale',))
 if not b: return ''
 try:
  r=subprocess.run([b,'ip','-4'],capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=1.8)
  for ln in (r.stdout or '').splitlines() if r.returncode==0 else ():
   if ln.strip().startswith('100.'): return ln.strip()
 except Exception: pass
 return ''
def _port(pt):
 try:
  with socket.create_connection(('127.0.0.1',pt),timeout=0.08): return True
 except Exception: return False
def _plat(): return 'darwin' if sys.platform=='darwin' else ('windows' if sys.platform=='win32' else 'linux')
def _pick_ip(nets):
 for n in nets:
  ip,nm=str(n.get('ip') or '').strip(),str(n.get('name') or '').lower()
  if ip and not ip.startswith(('127.','169.254.','172.17.','172.20.','172.28.')) and 'vethernet' not in nm and 'docker' not in nm: return ip
 return next((str(n.get('ip') or '').strip() for n in nets if str(n.get('ip') or '').strip() and not str(n.get('ip')).startswith('127.')),'')
def _sort_disks(ds): return sorted(ds,key=lambda x:(0 if str(x.get('mount') or '') in ('/','C:\\\\','C:') else (1 if not x.get('external') else 2),str(x.get('mount') or '').lower()))[:8]
def _mo():
 b=_fbin(('mo.cmd','mole.cmd','mo.exe','mo','mole') if sys.platform=='win32' else ('mo','mole'))
 if not b: return None
 cmd=['cmd','/c',b,'status','--json'] if b.lower().endswith(('.cmd','.bat')) else [b,'status','--json']
 try:
  r=subprocess.run(cmd,capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=8.5,env={**os.environ,'NO_COLOR':'1'})
  d=json.loads(r.stdout) if r.returncode==0 and (r.stdout or '').strip() else None
 except Exception: d=None
 if not isinstance(d,dict): return None
 hw,cpu,mem,dio,th=(d.get(k) if isinstance(d.get(k),dict) else {} for k in ('hardware','cpu','memory','disk_io','thermal'))
 disks=_sort_disks([{'mount':str(x.get('mount') or x.get('device') or '/')[:60],'device':str(x.get('device') or '')[:32],'used':int(x.get('used') or 0),'total':int(x.get('total') or 0),'usedPct':round(float(x.get('used_percent') or 0),1),'fstype':str(x.get('fstype') or '')[:16],'external':bool(x.get('external')),'smart':str(x.get('smart_status') or '')[:16]} for x in (d.get('disks') or []) if isinstance(x,dict) and int(x.get('total') or 0)>0])
 dk=disks[0] if disks else {}
 gpus=[{'name':str(g.get('name') or '')[:42],'usage':round(float(g.get('usage') or -1),1),'cores':int(g.get('core_count') or 0),'memUsed':int(g.get('memory_used') or 0),'memTotal':int(g.get('memory_total') or 0)} for g in (d.get('gpu') or [])[:2] if isinstance(g,dict) and g.get('name')]
 ns=[x for x in (d.get('network') or []) if isinstance(x,dict)]
 bat=next((x for x in (d.get('batteries') or []) if isinstance(x,dict)),None)
 tp=[{'name':str(p['name'])[:28],'cpu':round(float(p.get('cpu') or 0),1),'mem':round(float(p.get('memory') or 0),1)} for p in (d.get('top_processes') or [])[:5] if isinstance(p,dict) and p.get('name')]
 thermal={'cpuTemp':round(float(th.get('cpu_temp') or 0),1),'gpuTemp':round(float(th.get('gpu_temp') or 0),1),'batTemp':round(float(th.get('battery_temp') or 0),1),'fanRpm':int(th.get('fan_speed') or 0),'sysPowerW':round(float(th.get('system_power') or 0),1),'adapterPowerW':round(float(th.get('adapter_power') or 0),1)}
 return {'source':'mo','platform':_plat(),'healthScore':int(d.get('health_score') or 0),'healthMsg':str(d.get('health_score_msg') or ''),'uptime':str(d.get('uptime') or ''),'procs':int(d.get('procs') or 0),'zombies':int(d.get('zombie_count') or 0),'model':str(hw.get('model') or hw.get('cpu_model') or '')[:48],'cpuModel':str(hw.get('cpu_model') or '')[:48],'os':str(hw.get('os_version') or d.get('platform') or '')[:40],'cpuPct':round(float(cpu.get('usage') or 0),1),'cores':int(cpu.get('logical_cpu') or cpu.get('core_count') or os.cpu_count() or 0),'pCores':int(cpu.get('p_core_count') or 0),'eCores':int(cpu.get('e_core_count') or 0),'load':[round(float(cpu.get(k) or 0),2) for k in ('load1','load5','load15') if cpu.get(k) is not None],'gpu':gpus,'memUsed':int(mem.get('used') or 0),'memTotal':int(mem.get('total') or 0),'memPct':round(float(mem.get('used_percent') or 0),1),'memCached':int(mem.get('cached') or 0),'swapUsed':int(mem.get('swap_used') or 0),'swapTotal':int(mem.get('swap_total') or 0),'memPressure':str(mem.get('pressure') or ''),'diskUsed':int(dk.get('used') or 0),'diskTotal':int(dk.get('total') or 0),'diskPct':round(float(dk.get('usedPct') or 0),1),'disks':disks,'diskReadMbs':round(float(dio.get('read_rate') or 0),2),'diskWriteMbs':round(float(dio.get('write_rate') or 0),2),'netRxMbs':round(sum(float(n.get('rx_rate_mbs') or 0) for n in ns),2),'netTxMbs':round(sum(float(n.get('tx_rate_mbs') or 0) for n in ns),2),'ip':_pick_ip(ns),'tailscaleIp':_ts_ip(),'thermal':thermal,'batteryPct':round(float(bat.get('percent') or 0),1) if bat and bat.get('percent') is not None else None,'batteryCharging':str(bat.get('status') or '').lower() in ('charging','full','charged','ac') if bat else False,'batteryStatus':str(bat.get('status') or '') if bat else '','batteryHealth':str(bat.get('health') or '') if bat else '','batteryCycles':int(bat.get('cycle_count') or 0) if bat else 0,'rdpReady':_port(3389),'vncReady':_port(5900),'topProcs':tp}
def _up(s):
 s=max(0,int(s));d,r=divmod(s,86400);h,r=divmod(r,3600);m=r//60
 return f'{d}d {h}h' if d else (f'{h}h {m}m' if h else f'{m}m')
def _nat_disks():
 out=[]
 if sys.platform=='win32':
  try:
   mask=ctypes.windll.kernel32.GetLogicalDrives()
   for i in range(26):
    if mask&(1<<i):
     dr=f'{chr(65+i)}:\\\\'; dt=ctypes.windll.kernel32.GetDriveTypeW(dr)
     if dt in (2,3):
      try: du=shutil.disk_usage(dr); out.append({'mount':dr,'device':dr[:2],'used':int(du.used),'total':int(du.total),'usedPct':round((du.used/du.total)*100,1) if du.total else 0.0,'fstype':'','external':dt==2,'smart':''})
      except Exception: pass
  except Exception: pass
 else:
  try: du=shutil.disk_usage('/'); out.append({'mount':'/','device':'/','used':int(du.used),'total':int(du.total),'usedPct':round((du.used/du.total)*100,1) if du.total else 0.0,'fstype':'','external':False,'smart':''})
  except Exception: pass
 return _sort_disks(out)
def _nat():
 disks=_nat_disks(); dk=disks[0] if disks else {}
 dt,duu,dp=int(dk.get('total') or 0),int(dk.get('used') or 0),float(dk.get('usedPct') or 0.0)
 mt=mu=st=su=0;mp=cp=0.0;ld=[];up='';tp=[]
 if sys.platform.startswith('linux'):
  try:
   mi={p[0].rstrip(':'):int(p[1])*1024 for p in (l.split() for l in open('/proc/meminfo')) if len(p)>=2}
   mt=mi.get('MemTotal',0);mu=max(0,mt-mi.get('MemAvailable',mi.get('MemFree',0)));mp=round((mu/mt)*100,1) if mt else 0.0
   st=mi.get('SwapTotal',0);su=max(0,st-mi.get('SwapFree',st)); ld=[round(x,2) for x in os.getloadavg()]; up=_up(float(open('/proc/uptime').read().split()[0]))
   def _rs(): v=[int(x) for x in open('/proc/stat').readline().split()[1:8]]; return sum(v),v[3]+(v[4] if len(v)>4 else 0)
   a1,i1=_rs();time.sleep(0.12);a2,i2=_rs();cp=round(max(0.0,min(100.0,(1.0-(i2-i1)/max(1,a2-a1))*100.0)),1)
   r=subprocess.run(['ps','-eo','comm,%cpu,%mem','--no-headers','--sort=-%cpu'],capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=2)
   tp=[{'name':p[0][:28],'cpu':round(float(p[1]),1),'mem':round(float(p[2]),1)} for p in (l.split() for l in (r.stdout or '').splitlines()[:3]) if len(p)>=3]
  except Exception: pass
 elif sys.platform=='win32':
  try:
   class _MS(ctypes.Structure): _fields_=[('dwLength',ctypes.c_ulong),('dwMemoryLoad',ctypes.c_ulong),('ullTotalPhys',ctypes.c_ulonglong),('ullAvailPhys',ctypes.c_ulonglong),('ullTotalPageFile',ctypes.c_ulonglong),('ullAvailPageFile',ctypes.c_ulonglong),('ullTotalVirtual',ctypes.c_ulonglong),('ullAvailVirtual',ctypes.c_ulonglong),('ullAvailExtendedVirtual',ctypes.c_ulonglong)]
   ms=_MS();ms.dwLength=ctypes.sizeof(_MS)
   if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(ms)): mt,mu,mp=int(ms.ullTotalPhys),int(ms.ullTotalPhys-ms.ullAvailPhys),round(float(ms.dwMemoryLoad),1)
   up=_up(ctypes.windll.kernel32.GetTickCount64()/1000.0)
  except Exception: pass
 sc=max(10,min(100,int(round(100-max(0,cp-40)*0.45-max(0,mp-55)*0.6-max(0,dp-75)*0.8))))
 return {'source':'native','platform':_plat(),'healthScore':sc,'healthMsg':'Good' if sc>=80 else ('Fair' if sc>=60 else 'Busy'),'uptime':up,'procs':0,'zombies':0,'model':platform.machine() or '','cpuModel':'','os':f'{platform.system()} {platform.release()}'[:40],'cpuPct':cp,'cores':os.cpu_count() or 0,'pCores':0,'eCores':0,'load':ld,'gpu':[],'memUsed':mu,'memTotal':mt,'memPct':mp,'memCached':0,'swapUsed':su,'swapTotal':st,'memPressure':'high' if mp>=85 else ('warn' if mp>=70 else 'normal'),'diskUsed':duu,'diskTotal':dt,'diskPct':dp,'disks':disks,'diskReadMbs':0.0,'diskWriteMbs':0.0,'netRxMbs':0.0,'netTxMbs':0.0,'ip':'','tailscaleIp':_ts_ip(),'thermal':{},'batteryPct':None,'batteryCharging':False,'batteryStatus':'','batteryHealth':'','batteryCycles':0,'rdpReady':_port(3389),'vncReady':_port(5900),'topProcs':tp}
print(json.dumps(_mo() or _nat(),ensure_ascii=False))"""


def _find_cli(name, env_key=''):
    ev = os.environ.get(env_key, '').strip() if env_key else ''
    if ev and os.path.isfile(ev): return ev
    found = shutil.which(name)
    if found: return found
    home, exts = os.path.expanduser('~'), ('.exe', '.cmd', '') if os.name == 'nt' else ('',)
    dirs = [os.path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']
    if os.name == 'nt' and os.environ.get('LOCALAPPDATA'):
        la = os.environ['LOCALAPPDATA']
        dirs.extend([os.path.join(la, 'Programs', 'herdr-core'), os.path.join(la, 'Programs', 'herdr-app')])
    for d in dirs:
        for ext in exts:
            cand = os.path.join(d, name + ext)
            if os.path.isfile(cand) and (os.name == 'nt' or os.access(cand, os.X_OK)): return cand
    return None


def _run(cmd, timeout=5.0):
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=timeout, env={**os.environ, 'NO_COLOR': '1'})
        return r.returncode, (r.stdout or '').strip(), (r.stderr or '').strip()
    except Exception as exc:
        return -1, '', str(exc)


def _json_cmd(cmd, timeout=5.0):
    code, out, err = _run(cmd, timeout)
    if code != 0 or not out: return None, err or f'exit {code}'
    try: return json.loads(out), ''
    except Exception as exc: return None, str(exc)


def _short_fp(fp):
    parts = re.sub(r'\s+', ' ', str(fp or '')).strip().split(' ')
    return ' '.join(parts[:2]) if len(parts) >= 2 else (parts[0][:9] if parts else '')


def _parse_devices(text):
    out = []
    for raw in str(text or '').splitlines():
        line = raw.strip()
        if not line or line.lower().startswith(('no ', 'id ')): continue
        m = re.match(r'^([A-Za-z0-9_-]{4,24})\s+(\S+)\s+(.+)$', line)
        if m: out.append({'id': m.group(1), 'pairedAt': m.group(2), 'name': m.group(3).strip()})
    return out


def _aggregate_usage(usage):
    peers, relay_url, today_rx, today_tx = {}, '', 0, 0
    if not isinstance(usage, dict): return relay_url, peers, {'received': 0, 'sent': 0}
    for row in usage.get('recent') or []:
        if not isinstance(row, dict): continue
        if not relay_url and row.get('relay'): relay_url = str(row['relay'])
        name = str(row.get('name') or '').strip()
        if not name: continue
        cur = peers.setdefault(name, {'received': 0, 'sent': 0, 'kinds': []})
        cur['received'] += int(row.get('received') or 0)
        cur['sent'] += int(row.get('sent') or 0)
        k = str(row.get('kind') or '')
        if k and k not in cur['kinds']: cur['kinds'].append(k)
    days = usage.get('days') or []
    if days and isinstance(days[-1], dict):
        today_rx, today_tx = int(days[-1].get('received') or 0), int(days[-1].get('sent') or 0)
    return relay_url, peers, {'received': today_rx, 'sent': today_tx}


_METRICS_BOOT = f"import base64;exec(base64.b64decode('{base64.b64encode(_METRICS_PY.encode('utf-8')).decode('ascii')}').decode('utf-8'))"


def _probe_one_metrics(hc_bin, machine=None):
    py = sys.executable or ('python' if os.name == 'nt' else 'python3')
    if not machine: return _json_cmd([py, '-B', '-X', 'utf8', '-c', _METRICS_BOOT], 11.0)[0]
    if not hc_bin: return None
    is_win = bool(re.search(r'(?:^|[-_.])win(?:dows|\d*|$)', str(machine), re.I))
    for cand in (('python', 'py', 'python3') if is_win else ('python3', 'python')):
        pre = ['-3'] if cand == 'py' else []
        data, _ = _json_cmd([hc_bin, 'exec', '--on', machine, '--timeout', '11', '--', cand, *pre, '-B', '-X', 'utf8', '-c', _METRICS_BOOT], 12.0)
        if isinstance(data, dict): return data
    return None


def _collect_fleet_metrics(hc_bin, hc_machines):
    targets = [('__local__', None)] + [(m['name'], m['name']) for m in hc_machines if m.get('state') == 'connected' and m.get('name')]
    out = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(8, len(targets))) as ex:
        futs = {ex.submit(_probe_one_metrics, hc_bin, mach): key for key, mach in targets}
        for fut in concurrent.futures.as_completed(futs):
            try:
                res = fut.result(timeout=13.0)
                if isinstance(res, dict): out[futs[fut]] = res
            except Exception: pass
    return out


def probe_machines():
    hc_bin, host_bin = _find_cli('hc', 'HERDR_HC_BIN'), _find_cli('doriface-host', 'DORIFACE_HOST_BIN')
    hc_ver, host_ver, hc_machines = '', '', []
    if hc_bin:
        _, out, _ = _run([hc_bin, '--version'], 3.0)
        hc_ver = out.splitlines()[0] if out else ''
        data, _ = _json_cmd([hc_bin, 'machine', 'ls', '--json'], 5.0)
        for m in (data.get('machines') if isinstance(data, dict) else []) or []:
            if isinstance(m, dict) and not m.get('temporary'):
                hc_machines.append({'name': str(m.get('name') or ''), 'host': str(m.get('host') or ''), 'state': str(m.get('state') or 'unknown'), 'version': str(m.get('version') or ''), 'viaMesh': bool(m.get('via')), 'keepsRunning': m.get('keeps_running_after_logout')})
    mesh_members, revoked, uplink, sessions, records_count = [], [], None, None, 0
    mesh_ok, mesh_err, relay_url, peers_traffic, devices, today_traffic = False, '', '', {}, [], {'received': 0, 'sent': 0}
    if host_bin:
        _, out, _ = _run([host_bin, '--version'], 3.0)
        host_ver = out.splitlines()[0] if out else ''
        mesh, mesh_err = _json_cmd([host_bin, 'mesh', 'status', '--json'], 5.0)
        if isinstance(mesh, dict):
            mesh_ok = True
            uplink = mesh.get('uplink') if isinstance(mesh.get('uplink'), dict) else None
            sessions = mesh.get('sessions') if isinstance(mesh.get('sessions'), dict) else None
            records_count = int((mesh.get('records') or {}).get('count') or 0) if isinstance(mesh.get('records'), dict) else 0
            for mb in mesh.get('members') or []:
                if isinstance(mb, dict):
                    mesh_members.append({'name': str(mb.get('localName') or mb.get('name') or ''), 'meshName': str(mb.get('name') or ''), 'kind': str(mb.get('kind') or 'machine'), 'line': str(mb.get('line') or 'unknown'), 'lineReason': mb.get('lineReason'), 'presence': bool(mb.get('presence')), 'lastSync': mb.get('lastSync'), 'fingerprintShort': _short_fp(mb.get('fingerprint')), 'overCap': bool(mb.get('overCap')), 'revokeSuggested': bool(mb.get('revokeSuggested'))})
            for rv in mesh.get('revoked') or []:
                if isinstance(rv, dict):
                    revoked.append({'name': str(rv.get('localName') or rv.get('name') or ''), 'reason': str(rv.get('reason') or 'revoke'), 'at': rv.get('at')})
        usage, _ = _json_cmd([host_bin, 'relay', 'usage', '--json'], 5.0)
        relay_url, peers_traffic, today_traffic = _aggregate_usage(usage)
        code, dev_out, _ = _run([host_bin, 'devices', 'list'], 4.0)
        if code == 0: devices = _parse_devices(dev_out)
    return {
        'ok': True, 'collectedAt': datetime.now(timezone.utc).isoformat(),
        'hcVersion': hc_ver, 'hostVersion': host_ver, 'hostAvailable': bool(host_bin),
        'meshAvailable': mesh_ok, 'meshError': mesh_err if not mesh_ok else '',
        'uplink': uplink, 'relayUrl': relay_url, 'sessions': sessions, 'recordsCount': records_count,
        'todayTraffic': today_traffic, 'peersTraffic': peers_traffic, 'hcMachines': hc_machines,
        'meshMembers': mesh_members, 'devices': devices, 'revoked': revoked,
        'machineMetrics': _collect_fleet_metrics(hc_bin, hc_machines),
    }


if __name__ == '__main__':
    print(json.dumps(probe_machines(), ensure_ascii=False))
