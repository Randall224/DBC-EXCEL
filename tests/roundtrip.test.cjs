const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
function section(start, end) {
  const i = html.indexOf('  function ' + start + '(');
  const j = html.indexOf(end, i);
  assert.ok(i >= 0 && j > i);
  return html.slice(i, j);
}

const api = runInNewContext(
  section('indexToColLetters', '  function xmlEscape(') +
  section('parseCsvTo2D', '  function createPresetSheets(') +
  section('createPresetSheets', '   * 4. CAN 位序算法').split('\n  /*')[0] +
  section('normalizeByteOrder', '   * 5. 全局状态管理').replace(/\n  \/\*[^/]*$/, '') +
  section('computeDiagnostics', '   * 7. 文件导入').split('\n  /*')[0] +
  '(function () { let msgs; return { frameExportIssue, muxCycleIssue, parseSymToMessages, generateSymFromMessages, createPresetSheets, sampleDbc: SAMPLE_DBC_TEXT, parseDbcToMessages, parseRowsToMessages: (rows) => parseSheetWithSchema(rows).messages, parseSheetWithSchema, generateDbcFromMessages, messagesToSheetRows, parseCsvTo2D, rowsToCsvString, lint(input) { globalThis.getCurrentMessages = () => input; return computeDiagnostics(); } }; })()'
);

const standardFixture = String.raw`BU_: TX ECU_A ECU_B
BO_ 291 Standard: 6 TX
 SG_ Temperature : 0|8@1- (0.5,-10) [-74|53.5] "degC" ECU_A,ECU_B
 SG_ BigEndian : 15|12@0- (1,0) [-2048|2047] "" ECU_B
 SG_ Unassigned : 24|1@1+ (1,0) [0|1] "" Vector__XXX
BO_ 2147483939 Extended: 8 TX
 SG_ Selector M : 0|4@1+ (1,0) [0|15] "" ECU_A
 SG_ Branch1 m1 : 8|8@1+ (1,0) [0|255] "" ECU_A
 SG_ Branch2 m2 : 8|8@1+ (1,0) [0|255] "" ECU_B
BO_ 801 Empty: 0 Vector__XXX
VAL_ 291 Temperature -1 "Mode1, \"quoted\" \\ path";
VAL_ 2147483939 Branch1 1 "State1" 2 "State2";`;

function verify(output) {
  assert.match(output, /^BO_ 291 Standard: 6 TX$/m);
  assert.match(output, /^BO_ 2147483939 Extended: 8 TX$/m);
  assert.match(output, /^BO_ 801 Empty: 0 Vector__XXX$/m);
  assert.match(output, /Temperature : 0\|8@1- \(0\.5,-10\) \[-74\|53\.5\] "degC" ECU_A,ECU_B$/m);
  assert.match(output, /BigEndian : 15\|12@0- .* ECU_B$/m);
  assert.match(output, /Unassigned : 24\|1@1\+ .* Vector__XXX$/m);
  assert.match(output, /SG_ Selector M : 0\|4@1\+/);
  assert.match(output, /SG_ Branch1 m1 : 8\|8@1\+/);
  assert.match(output, /SG_ Branch2 m2 : 8\|8@1\+/);
  assert.match(output, /VAL_ 291 Temperature -1 "Mode1, \\"quoted\\" \\\\ path" ;/);
  assert.match(output, /VAL_ 2147483939 Branch1 1 "State1" 2 "State2" ;/);
}

for (const format of ['Motorola LSB', 'Motorola MSB']) {
  test('direct DBC regeneration, ' + format, () => {
    verify(api.generateDbcFromMessages(api.parseDbcToMessages(standardFixture, format), 'test'));
  });
  for (const layout of ['hierarchical', 'flat']) {
    test('DBC → CSV → DBC: ' + format + ', ' + layout, () => {
      const rows = api.messagesToSheetRows(api.parseDbcToMessages(standardFixture, format), layout);
      assert.ok(rows.every((row) => row.length === rows[0].length));
      const imported = api.parseRowsToMessages(api.parseCsvTo2D(api.rowsToCsvString(rows)));
      verify(api.generateDbcFromMessages(imported, 'test'));
      assert.equal(api.lint(imported).overlapCount, 0);
      imported[1].signals.at(-1).mux = 'm1';
      assert.equal(api.lint(imported).overlapCount, 8);
    });
  }
}

test('extended multiplex definitions and ranges survive table round trip', () => {
  const fixture = '\nBO_ 1 Multiplex: 8 TX\n SG_ Top M : 0|8@1+ (1,0) [0|255] "" RX\n SG_ Sub m1M : 8|8@1+ (1,0) [0|255] "" RX\n SG_ Branch m2 : 16|8@1+ (1,0) [0|255] "" RX\nSG_MUL_VAL_ 1 Sub Top 1-1;\nSG_MUL_VAL_ 1 Branch Sub 2-5, 7-9;\n';
  const msgs = api.parseRowsToMessages(api.messagesToSheetRows(api.parseDbcToMessages(fixture), 'hierarchical'));
  const output = api.generateDbcFromMessages(msgs, 'test');
  assert.match(output, /SG_ Sub m1M :/);
  assert.match(output, /SG_MUL_VAL_ 1 Sub Top 1-1;/);
  assert.match(output, /SG_MUL_VAL_ 1 Branch Sub 2-5, 7-9;/);
});

test('legacy flat table, exact English headers, and repeated names with different IDs', () => {
  const rows = [
    ['Message', 'Message ID', 'Signal', 'Length', 'Byte Order', 'Scale Factor', 'Start Bit', 'DLC'],
    ['A', '291', 'Status', '8', 'Intel', '0.5', '0', '6'],
    ['A', '0x123', 'Counter', '8', 'Intel', '', '8', '6'],
    ['A', '0x123x', 'State', '8', 'Intel', '', '0', '6']
  ];
  const msgs = api.parseRowsToMessages(rows);
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].signals.length, 2);
  assert.equal(msgs[0].signals[0].factor, 0.5);
  // DBC 报文名必须唯一：同名不同 ID 的第二条报文自动改名为 A_2（归一化去重，非数据丢失）
  assert.equal(msgs[1].name, 'A_2');
  assert.match(api.generateDbcFromMessages(msgs, 'test'), /BO_ 2147483939 A_2: 6/);
});

test('bad sign and mux fall back with anomalies instead of failing', () => {
  const rows = api.messagesToSheetRows(api.parseDbcToMessages(standardFixture), 'flat');
  const signCol = rows[0].findIndex((h) => String(h).includes('数据类型') || String(h).includes('符号类型'));
  const muxCol = rows[0].findIndex((h) => String(h).includes('复用标记'));
  rows[1][signCol] = 'unknown';
  const parsed = api.parseSheetWithSchema(rows);
  assert.ok(parsed.rowAnomalies.some((a) => a.kind === 'invalid_valtype'));
  assert.equal(parsed.messages[0].signals[0].signed, false);
  rows[1][signCol] = 'Signed';
  rows[1][muxCol] = 'M7';
  const parsed2 = api.parseSheetWithSchema(rows);
  assert.ok(parsed2.rowAnomalies.some((a) => a.kind === 'invalid_mux'));
  assert.equal(parsed2.messages[0].signals[0].mux || '', '');
});

test('public demos use invented nodes and preserve frame semantics', () => {
  const dbc = api.parseDbcToMessages(api.sampleDbc);
  assert.equal(dbc.length, 3);
  const regenerated = api.generateDbcFromMessages(
    api.parseRowsToMessages(api.messagesToSheetRows(dbc, 'hierarchical')), 'sample');
  assert.match(regenerated, /^BO_ 18 DemoPattern: 2 DemoConsole$/m);
  assert.match(regenerated, /^BO_ 2147483666 DemoFeedback: 2 DemoExhibit$/m);
  assert.match(regenerated, /^BO_ 33 DemoHeartbeat: 0 DemoConsole$/m);
  assert.match(regenerated, /DemoTempo m2 : 8\|8@1\+ \(0\.5,0\)/);
  assert.match(regenerated, /DemoDelta : 7\|8@0-/);

  const sheets = api.createPresetSheets();
  assert.deepEqual(Object.keys(sheets), ['虚构图案', '虚构灯牌', '虚构计数']);
  for (const messages of [...Object.values(sheets), dbc]) assert.equal(api.lint(messages).overlapCount, 0);
  for (const sample of [...Object.values(sheets).flat(), ...dbc]) {
    assert.match(sample.name, /^Demo/);
    assert.match(sample.txNode, /^Demo/);
    for (const signal of sample.signals) assert.match(signal.name, /^Demo/);
  }
});

test('value-table text with negative, single, or semicolon-separated entries survives DBC export', () => {
  const msgs = api.parseDbcToMessages(standardFixture, 'Motorola LSB');
  const sig = msgs[0].signals[0];
  sig.enumValues = undefined;
  sig.valDesc = '-1:Fault\n0:Normal\n1:On';
  assert.match(api.generateDbcFromMessages(msgs, 'test'), /VAL_ 291 Temperature -1 "Fault" 0 "Normal" 1 "On" ;/);
  sig.valDesc = '1:On';
  assert.match(api.generateDbcFromMessages(msgs, 'test'), /VAL_ 291 Temperature 1 "On" ;/);
  sig.valDesc = '0:Off;1:On';
  assert.match(api.generateDbcFromMessages(msgs, 'test'), /VAL_ 291 Temperature 0 "Off" 1 "On" ;/);
});

test('ECU matrix columns with dash placeholders and tick/Y receiver marks are kept', () => {
  const header = ['Msg Name', 'Msg ID', 'Signal Name', 'Start Bit', 'Bit Length', 'Byte Order', 'VCU', 'AC', 'PTC'];
  const msgs = api.parseRowsToMessages([
    header,
    ['Cmd1', '0x123', 'TempSet', '0', '8', 'Intel', 'S', '√', '-'],
    ['Sts1', '0x124', 'Mode', '0', '4', 'Intel', 'R', 'S', '√'],
    ['Sts2', '0x125', 'Mode2', '0', '4', 'Intel', '-', 'R', 'S']
  ]);
  assert.equal(JSON.stringify(msgs.map((m) => [m.name, m.txNode, m.rxNode])), JSON.stringify([
    ['Cmd1', 'VCU', 'AC'],
    ['Sts1', 'AC', 'VCU,PTC'],
    ['Sts2', 'PTC', 'AC']
  ]));
  assert.equal(msgs[0].signals[0].rxNode, 'AC');

  const yMsgs = api.parseRowsToMessages([
    header,
    ['Cmd1', '0x123', 'TempSet', '0', '8', 'Intel', 'S', 'Y', '-'],
    ['Sts1', '0x124', 'Mode', '0', '4', 'Intel', 'Y', 'S', '-']
  ]);
  assert.equal(JSON.stringify(yMsgs.map((m) => [m.txNode, m.rxNode])), JSON.stringify([['VCU', 'AC'], ['AC', 'VCU']]));
});

test('abbreviated 报文名/信号名/因子 headers and unknown name columns are not swapped', () => {
  const rows = [
    ['报文名', '报文ID', '周期', '信号名', '起始位', '信号长度', '字节序', '数据类型', '因子', '偏移', '最小值', '最大值', '单位'],
    ['VCU_Status', '0x100', '100', 'VehicleSpeed', '0', '16', 'Intel', 'Unsigned', '0.01', '0', '0', '655.35', 'km/h'],
    ['VCU_Status', '0x100', '100', 'MotorTemp', '16', '8', 'Intel', 'Signed', '1', '0', '-128', '127', 'degC'],
    ['AC_Status', '0x200', '500', 'FanSpeed', '0', '8', 'Intel', 'Unsigned', '1', '0', '0', '255', '%'],
    ['AC_Status', '0x200', '500', 'CabinTemp', '8', '8', 'Intel', 'Signed', '0.5', '-40', '-40', '87.5', 'degC']
  ];
  const msgs = api.parseRowsToMessages(rows);
  assert.equal(msgs[0].name, 'VCU_Status');
  assert.equal(msgs[0].signals.map((s) => s.name).join(','), 'VehicleSpeed,MotorTemp');
  assert.equal(msgs[0].signals[0].factor, 0.01);
  // 表头完全不认识时，内容画像应靠重复率区分报文名列与信号名列，而不是先到先得
  const unknown = rows.map((r) => r.slice());
  unknown[0][0] = '列A';
  unknown[0][3] = '列D';
  const msgs2 = api.parseRowsToMessages(unknown);
  assert.equal(msgs2[0].name, 'VCU_Status');
  assert.equal(msgs2[0].signals.map((s) => s.name).join(','), 'VehicleSpeed,MotorTemp');
});

test('bitfield value descriptions become enum options keyed by bit value', () => {
  const msgs = api.parseDbcToMessages(standardFixture, 'Motorola LSB');
  const sig = msgs[0].signals[0];
  sig.enumValues = undefined;
  sig.valDesc = '0x00: 无故障\nBit0: IGBT故障(ErrorLevel=3)\nBit1: 高压过压(ErrorLevel=2)\nBit2: 高压欠压\nBit10: 通信故障';
  assert.match(api.generateDbcFromMessages(msgs, 'test'),
    /VAL_ 291 Temperature 0 "无故障" 1 "IGBT故障" 2 "高压过压" 4 "高压欠压" 1024 "通信故障" ;/);
  // Range descriptions stay a single explicit entry, not 64 expanded options.
  sig.valDesc = '00: 无编号\n01-64: PTC 编号 (PTC_1 为1)';
  assert.match(api.generateDbcFromMessages(msgs, 'test'), /VAL_ 291 Temperature 0 "无编号" ;/);
});

test('explicit decimal IDs and mixed byte orders override column heuristics', () => {
  const rows = [
    ['Message', 'Message ID (DEC)', 'Frame Type', 'Signal', 'Start Bit', 'Bit Length', 'Byte Order', 'Scale Factor'],
    ['Tile', 291, 'Standard', 'Index', 0, 8, 'Intel', 1],
    ['Tile', 291, 'Standard', 'Shade', 15, 8, 'Motorola', 1e-10],
    ['Panel', 12345678, 'Extended', 'Gain', 0, 8, 'Intel', 1]
  ];
  const parsed = api.parseSheetWithSchema(rows);
  const dbc = api.generateDbcFromMessages(parsed.messages, 'synthetic');
  assert.match(dbc, /BO_ 291 Tile:/);
  assert.match(dbc, /BO_ 2159829326 Panel:/);
  assert.match(dbc, /Shade : 15\|8@0\+ \(1e-10,/);
  assert.ok(parsed.messages[0].signals[1].max > 0);
  rows[1][1] = rows[2][1] = '0x00000123';
  assert.equal(api.parseRowsToMessages(rows)[0].frameType, 'Standard');
  for (const bad of ['wrong','0x20000123','-1','1.5','0x800']) {
    rows[1][1] = bad;
    assert.ok(api.parseSheetWithSchema(rows).rowAnomalies.some(x => x.kind === 'invalid_id' && x.excelRow === 2));
  }
});

function symRoundtrip(body, mode = 'hierarchical', adaptNotesOut = null) {
  const msgs = api.parseSymToMessages('FormatVersion=6.0\nTitle="Tiles"\n' + body);
  const rows = api.messagesToSheetRows(msgs, mode);
  const parsed = api.parseRowsToMessages(api.parseCsvTo2D(api.rowsToCsvString(rows)));
  return api.generateSymFromMessages(parsed, 'Tiles', adaptNotesOut).replace(/\r/g,'');
}
test('SYM shared definitions and direction survive both CSV layouts', () => {
  const body = '{SIGNALS}\nSig=Level unsigned 8 /f:0.5\n{SEND}\n[Tile]\nID=123h\nLen=2\nSig=Level 0\n{RECEIVE}\n[Panel]\nID=124h\nLen=2\nSig=Level 8';
  for (const layout of ['flat','hierarchical']) {
    const out = symRoundtrip(body, layout);
    assert.match(out,/Sig=Level unsigned 8 \/f:0\.5/);
    assert.match(out,/\{SEND\}[\s\S]*Sig=Level 0[\s\S]*\{RECEIVE\}[\s\S]*Sig=Level 8/);
  }
});
test('SYM branch sets survive table conversion and bad definitions fail with line numbers', () => {
  const head = '{SENDRECEIVE}\n[Tile]\nID=123h\nLen=2\n';
  const branches = 'Mux=Page_A 0,8 0Ah\nVar=X unsigned 8,8\n[Tile]\nLen=2\nMux=Page_B 0,8 0Bh\nVar=X unsigned 8,8\n[Tile]\nLen=2\nMux=Page_C 0,8 10h\nVar=Y unsigned 8,8';
  const out = symRoundtrip(head+branches);
  assert.equal((out.match(/Var=X /g)||[]).length,2);
  assert.deepEqual([...out.matchAll(/^Mux=\S+ 0,8 (\d+)/gm)].map(m=>m[1]),['10','11','16']);
  for (const bad of [head.replace('123h','123h-125h'),head+'Sig=Missing 0',head+branches.replace('Len=2','Len=8'),head+branches.replace('X unsigned','X signed')]) {
    assert.throws(() => symRoundtrip(bad), /SYM 第 \d+ 行/);
  }
});

test('DBC line boundaries, multiline mux and signed defaults', () => {
  const input = 'BO_ 12 Show: 2 Tx__A\n SG_ Page M : 0 | 8 @ 1+ (1,0) [0|255] "" Tx_A\n SG_ Tint m1 : 8|8@1- (1,0) [-128|127] "" Tx_A\n' +
    'CM_ SG_ 12 Tint "sample\nBO_ 13 Extra: 0 Tx\nend";\nBA_DEF_DEF_ "GenMsgCycleTime" 50;\nBA_DEF_DEF_ "GenSigStartValue" 4;\nBA_ "GenSigStartValue" SG_ 12 Tint -1.25e+0;\nSG_MUL_VAL_ 12 Tint Page 1-2,\n7-9;';
  const msgs = api.parseDbcToMessages(input);
  assert.equal(msgs.length,1);
  const out = api.generateDbcFromMessages(api.parseRowsToMessages(api.messagesToSheetRows(msgs, 'flat')), 'Synthetic');
  assert.match(out,/BU_: Tx__A Tx_A/);
  assert.match(out,/GenMsgCycleTime" BO_ 12 50;/);
  assert.match(out,/GenSigStartValue" SG_ 12 Page 4;/);
  assert.match(out,/GenSigStartValue" SG_ 12 Tint -1.25;/);
  assert.match(out,/SG_MUL_VAL_ 12 Tint Page 1-2, 7-9;/);
  assert.throws(()=>api.parseDbcToMessages('BO_ 11 Alpha: 2 Tx\nBO_ 12 Bad: 8\n SG_ Tint : 8|8@1+ (1,0) [0|255] "" Tx'), /第 2 行/);
});

test('overlap checks compare selector ranges, including an ordinary branch', () => {
  const msgs = api.parseDbcToMessages('BO_ 42 Lamp: 2 Tx\n SG_ Page M : 0|8@1+ (1,0) [0|255] "" Rx\n SG_ X m1 : 8|8@1+ (1,0) [0|255] "" Rx\n SG_ Y m3 : 8|8@1+ (1,0) [0|255] "" Rx\nSG_MUL_VAL_ 42 X Page 1-2, 4-5;');
  assert.equal(api.lint(msgs).overlapCount, 0);
  msgs[0].signals[2].mux = 'm2';
  assert.equal(api.lint(msgs).overlapCount, 8);
});

test('SYM adapts changed enum keys with notes, refuses contradictory cycles and ambiguous branch expansion', () => {
  const body = '{SENDRECEIVE}\n[Demo]\nID=123h\nLen=1\nVar=X unsigned 0,8 /e:Codes';
  const enums = '{ENUMS}\nEnum=Codes(1="On", 2="Off")\n';
  assert.match(symRoundtrip(enums+body), /1="On", 2="Off"/);
  // YJ 2026-12-31 裁定接受放宽：越界键丢弃、重复标签自动编号，但必须经 adaptNotes 提示用户，不得静默
  const dropNotes = [];
  const dropped = symRoundtrip(enums.replace('2="Off"','256="Off"')+body, 'hierarchical', dropNotes);
  assert.match(dropped, /Enum=VtSig_X\(1="On"\)/);
  assert.doesNotMatch(dropped, /256=/);
  assert.ok(dropNotes.some((n) => /已忽略越界或重复枚举键 256/.test(n)), dropNotes.join(';'));
  const renameNotes = [];
  const renamed = symRoundtrip(enums.replace('2="Off"','2="On"')+body, 'hierarchical', renameNotes);
  assert.match(renamed, /1="On_1", 2="On_2"/);
  assert.ok(renameNotes.some((n) => /重复枚举状态名.*_1\/_2/.test(n)), renameNotes.join(';'));
  // 重复键与残缺枚举仍是硬错误
  for (const bad of ['1="Off"', 'junk']) {
    assert.throws(() => symRoundtrip(enums.replace('2="Off"',bad)+body), /枚举/);
  }
  assert.throws(() => symRoundtrip(body.replace(' /e:Codes','\nCycleTime=5\nCycleTime=7')), /周期/);
  const msgs = api.parseDbcToMessages('BO_ 33 Box: 2 Tx\n SG_ Mode M : 0|8@1+ (1,0) [0|255] "" Rx\n SG_ X m1 : 8|8@1+ (1,0) [0|255] "" Rx\nSG_MUL_VAL_ 33 X Mode 1-5;');
  // 同属放宽：覆盖全部已列分支的复用信号展开为各分支变量，回读归并为公共信号，必须经 adaptNotes 提示
  const muxNotes = [];
  const expanded = api.generateSymFromMessages(msgs, 'Test', muxNotes);
  assert.match(expanded, /Mux=Mode_1/);
  assert.match(expanded, /Mux=Mode_5/);
  assert.ok(muxNotes.some((n) => /归并为公共信号/.test(n)), muxNotes.join(';'));
});
test('SYM description cannot silently change byte order or scale', () => {
  const msg = api.parseSymToMessages('{SEND}\n[Tile]\nID=123h\nLen=1\nVar=X unsigned 0,8 /ln:"note -m /f:5 end" /f:0.5')[0];
  assert.equal(msg.signals[0].format, 'Intel');
  assert.equal(msg.signals[0].factor, 0.5);
});

test('malformed metadata and unsupported extra transmitters cannot disappear', () => {
  const dbc = 'BO_ 23 Tile: 1 Tx\n SG_ A : 0|8@1+ (1,0) [0|255] "" Rx\n';
  for (const bad of ['VAL_ 23 A 0 "Off" 1 ;','VAL_ 23 A 1 "On" 1 "Off";','VAL_ 23 Unknown 1 "On";',
      'SIG_VALTYPE_ 23 A : 4;', 'SIG_VALTYPE_ 23 A : 3;', 'BO_TX_BU_ 23 : Tx,Tx2;']) {
    assert.throws(()=>api.parseDbcToMessages(dbc + bad), /第 3 行|重复|不支持|找不到/);
  }
});
test('invalid matrix fields retain source row diagnostics even for skipped zero-length signals', () => {
  const cols = ['Message','Message ID','Frame Type','Signal','Start Bit','Bit Length','Byte Order','DLC','Factor','Offset','Data Type'];
  for (const [col,value] of [[4,-1],[5,0],[5,-1],[6,'unknown'],[7,65]]) {
    const row = ['Tile','0x123','Standard','Shade',0,8,'Intel',8,1,0,'Signed'];
    row[col] = value;
    assert.ok(api.parseSheetWithSchema([cols,row]).rowAnomalies.some(x=>x.excelRow===2), String(value));
  }
});

test('missing layout stays blank, zero is valid and the first explicit DLC wins', () => {
  const header = ['Message','Message ID','Frame Type','Signal','Start Bit','Bit Length','Byte Order','DLC','Factor','Offset','Data Type'];
  const a = ['Tile','0x123','Standard','A',0,8,'Intel','',1,0,'Signed'];
  const b = ['Tile','0x123','Standard','B',8,8,'Intel',2,1,0,'Signed'];
  const parse = (...rows) => api.parseSheetWithSchema([header, ...rows]);
  const msg = parse(a,b).messages[0];
  assert.equal(msg.dlc, 2);
  assert.equal(msg.signals[0].startBit, 0);
  assert.equal(parse(a.with(4,''),b).messages[0].signals[0].startBit, '');
  assert.equal(parse(a,b.with(5,'')).messages[0].signals[1].length, '');
  for (const row of [b, b.with(0,'').with(1,'').with(2,'')]) {
    const {rowAnomalies} = parse(a.with(7,8),row);
    assert.ok(rowAnomalies.some(x => x.excelRow === 3 && /DLC 2.*第 2 行.*DLC 8/.test(x.detail)));
  }
  assert.equal(parse(a.with(7,0),b).messages[0].dlc, 0);
});

test('mux dependency checks allow shared parents and detect self and indirect cycles', () => {
  const root = {name:'Top', mux:'M', sourceLine:2};
  const branch = (name, row, parent) => ({name, excelRow:row, mux:'m1M', muxRules:[[parent,'1-1']]});
  const a = branch('A',3,'Top');
  const b = branch('B',4,'A');
  const c = branch('C',5,'A');
  const msg = {name:'Box', signals:[root,a,b,c]};
  assert.equal(api.muxCycleIssue(msg),'');
  a.muxRules = [['Top','0-0'],['C','2-2']];
  assert.match(api.muxCycleIssue(msg),/循环.*A.*第 3 行.*C.*第 5 行.*A/);
  a.muxRules = [['A','1-1']];
  assert.match(api.muxCycleIssue(msg),/自引用.*A.*第 3 行/);
  assert.equal(api.muxCycleIssue({name:'Other', signals:[root,branch('A',3,'Top')]}),'');
  assert.match(api.muxCycleIssue({name:'Implicit', signals:[
    {...root,muxRules:[['Sub','1-1']]}, {name:'Sub',mux:'m1M'}
  ]}), /循环.*Top.*Sub.*Top/);
});

test('SYM length provenance distinguishes implicit, inherited and explicit zero', () => {
  const head = '{SENDRECEIVE}\n[Tile]\nID=123h\n';
  const [implicit] = api.parseSymToMessages(head+'Var=X unsigned 0,8');
  assert.equal(implicit.dlc, 8);
  assert.match(implicit.symNotices[0], /第 2 行.*默认值 8/);
  const [empty] = api.parseSymToMessages(head+'Len=0');
  assert.equal(empty.dlc, 0);
  assert.equal(empty.symNotices, undefined);
  const [inherited] = api.parseSymToMessages(head+'Mux=P_1 0,8 1\nVar=X unsigned 8,8\n[Tile]\nLen=2\nMux=P_2 0,8 2\nVar=Y unsigned 8,8');
  assert.match(inherited.symNotices[0], /第 2 行.*第 7 行.*2 字节/);
});

test('SYM repeated selector values report both lines and retain compatible variables', () => {
  const input = '{SENDRECEIVE}\n[Tile]\nID=123h\nLen=3\nMux=P_1 0,8 1\nVar=X unsigned 8,8\n[Tile]\nLen=3\nMux=Alt 0,8 01h\nVar=Y unsigned 16,8';
  const [msg] = api.parseSymToMessages(input);
  assert.match(msg.symNotices[0], /选择值 1.*第 5 行.*第 9 行.*合并/);
  assert.equal(msg.signals.filter(s=>s.mux==='m1').length, 2);
  assert.equal(api.parseSymToMessages(input.replace('01h','2'))[0].symNotices, undefined);
  assert.throws(()=>api.parseSymToMessages(input.replace('Y unsigned','X signed')), /属性冲突/);
});

test('FD guard resolves local enum order, defaults and explicit overrides without flagging unused labels', () => {
  const body = 'BO_ 291 Tile: 8 Vector__XXX\n SG_ A : 0|8@1+ (1,0) [0|255] "" Vector__XXX\n';
  const def = 'BA_DEF_ BO_ "VFrameFormat" ENUM "StandardCAN_FD","StandardCAN";\n';
  const check = extra => api.frameExportIssue(api.parseDbcToMessages(body+extra));
  assert.equal(check(def),'');
  assert.equal(check(def+'BA_ "VFrameFormat" BO_ 291 1;'),'');
  assert.match(check(def+'BA_ "VFrameFormat" BO_ 291 0;'),/第 4 行.*StandardCAN_FD/);
  assert.match(check('BA_ "VFrameFormat" BO_ 291 14;'),/枚举未解析/);
  assert.match(check('BA_ "VFrameFormat" BO_ 291 "StandardCAN_FD";'),/CAN FD/);
  const defaults = 'BA_DEF_DEF_ "VFrameFormat" "StandardCAN_FD";\n';
  assert.match(check(defaults),/CAN FD/);
  assert.equal(check(def+defaults+'BA_ "VFrameFormat" BO_ 291 1;'),'');
  assert.equal(check('CM_ BO_ 291 "CAN FD";'),'');
});

test('FD flag on a later signal row blocks the containing frame, not signal names or negative flags', () => {
  const rows = [['Message','Message ID','Frame Type','Signal','Start Bit','Bit Length','Byte Order','DLC','CAN FD'],
    ['Tile','0x123','Standard','CANFD',0,8,'Intel',8,'No'],
    ['Tile','0x123','Standard','B',8,8,'Intel',8,'0']];
  assert.equal(api.frameExportIssue(api.parseRowsToMessages(rows)),'');
  rows[2][8]='Yes';
  assert.match(api.frameExportIssue(api.parseRowsToMessages(rows)),/第 3 行.*CAN FD/);
});

test('spreadsheet numeric VFrameFormat warns for FD codes, preserving classic codes', () => {
  const cols = ['Message','Message ID','Frame Type','Signal','Start Bit','Bit Length','Byte Order','DLC','VFrameFormat'];
  for (const value of [0,1,14,15]) {
    const type = value % 2 ? 'Extended' : 'Standard';
    const rows = [cols,['Tile','0x123',type,'A',0,8,'Intel',8,value]];
    const issue = api.frameExportIssue(api.parseRowsToMessages(rows));
    if (value >= 14) assert.match(issue, /第 2 行.*VFrameFormat=.*CAN FD/);
    else assert.equal(issue, '');
  }
});
