const entries = [];

for (let i = 0; i < 26; i++) {
  entries.push([`Key${String.fromCharCode(65 + i)}`, 0x04 + i]);
}
for (let i = 0; i < 9; i++) {
  entries.push([`Digit${i + 1}`, 0x1e + i]);
}
entries.push(
  ['Digit0', 0x27],
  ['Enter', 0x28],
  ['Escape', 0x29],
  ['Backspace', 0x2a],
  ['Tab', 0x2b],
  ['Space', 0x2c],
  ['Minus', 0x2d],
  ['Equal', 0x2e],
  ['BracketLeft', 0x2f],
  ['BracketRight', 0x30],
  ['Backslash', 0x31],
  ['IntlHash', 0x32],
  ['Semicolon', 0x33],
  ['Quote', 0x34],
  ['Backquote', 0x35],
  ['Comma', 0x36],
  ['Period', 0x37],
  ['Slash', 0x38],
  ['CapsLock', 0x39],
);
for (let i = 0; i < 12; i++) {
  entries.push([`F${i + 1}`, 0x3a + i]);
}
entries.push(
  ['PrintScreen', 0x46],
  ['ScrollLock', 0x47],
  ['Pause', 0x48],
  ['Insert', 0x49],
  ['Home', 0x4a],
  ['PageUp', 0x4b],
  ['Delete', 0x4c],
  ['End', 0x4d],
  ['PageDown', 0x4e],
  ['ArrowRight', 0x4f],
  ['ArrowLeft', 0x50],
  ['ArrowDown', 0x51],
  ['ArrowUp', 0x52],
  ['Lang1', 0x90],
  ['HangulMode', 0x90],
  ['Lang2', 0x91],
  ['HanjaMode', 0x91],
  ['ControlLeft', 0xe0],
  ['ShiftLeft', 0xe1],
  ['AltLeft', 0xe2],
  ['MetaLeft', 0xe3],
  ['ControlRight', 0xe4],
  ['ShiftRight', 0xe5],
  ['AltRight', 0xe6],
  ['MetaRight', 0xe7],
);

const codeMap = {};
const hidMap = {};
for (const [code, hid] of entries) {
  codeMap[code] = hid;
  if (hidMap[hid] === undefined) hidMap[hid] = code;
}

export const CODE_TO_HID = Object.freeze(codeMap);
export const HID_TO_CODE = Object.freeze(hidMap);

export function codeToHid(code) {
  return CODE_TO_HID[code] ?? 0;
}

export function isImeTriggerKey(code, mods = {}, opts = {}) {
  if (code === 'HangulMode' || code === 'Lang1') return true;
  const isNum = typeof mods === 'number';
  const shift = isNum ? Boolean(mods & 1) : Boolean(mods && (mods.shift || mods.shiftKey));
  const ctrl = isNum ? Boolean(mods & 2) : Boolean(mods && (mods.ctrl || mods.ctrlKey));
  const alt = isNum ? Boolean(mods & 4) : Boolean(mods && (mods.alt || mods.altKey));
  const meta = isNum ? Boolean(mods & 8) : Boolean(mods && (mods.meta || mods.metaKey));
  if (code === 'AltRight' && !ctrl && !meta) return true;
  if (code === 'Space' && !alt && !meta) {
    const allowShiftSpace = Boolean(opts.shiftSpace ?? (!isNum && mods && mods.shiftSpace));
    const allowCtrlSpace = Boolean(opts.ctrlSpace ?? (!isNum && mods && mods.ctrlSpace));
    if (allowShiftSpace && shift && !ctrl) return true;
    if (allowCtrlSpace && ctrl && !shift) return true;
  }
  return false;
}
