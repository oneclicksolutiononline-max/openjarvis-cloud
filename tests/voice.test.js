import { test } from 'node:test';
import assert from 'node:assert/strict';
globalThis.window = {}; // voice.js only probes for browser speech APIs at load
const { turnGapMs, isEcho, splitSpeakable } = await import('../public/voice.js');

test('pause tolerance: waits longer when the sentence is clearly unfinished', () => {
  assert.equal(turnGapMs('उद्याची मीटिंग किती वाजता आहे', 700), 700);
  assert.ok(turnGapMs('मला एक रिपोर्ट हवा आहे आणि', 700) >= 2400, 'trailing "आणि"');
  assert.ok(turnGapMs('open chrome and', 700) >= 2400);
  assert.ok(turnGapMs('मुझे बताओ कि', 700) >= 2400);
  assert.ok(turnGapMs('हो', 700) > 700, 'very short phrases get a little longer');
});
test('barge-in ignores JARVIS hearing its own voice', () => {
  const spoken = 'नमस्कार सर, आजचे हवामान स्वच्छ आहे आणि तापमान तीस अंश आहे.';
  assert.equal(isEcho('आजचे हवामान स्वच्छ आहे', spoken), true);
  assert.equal(isEcho('थांब जार्विस मला दुसरे विचारायचे आहे', spoken), false);
  assert.equal(isEcho('', spoken), true);
});
test('replies are spoken sentence by sentence while still streaming', () => {
  const a = splitSpeakable('नमस्कार सर. आज तीन मीटिंग आहेत। पहिली दहा वा');
  assert.deepEqual(a.parts, ['नमस्कार सर. आज तीन मीटिंग आहेत।'], 'very short sentences are joined so each voice request is worthwhile');
  assert.equal(a.rest, 'पहिली दहा वा');
  assert.deepEqual(splitSpeakable(a.rest + 'जता.', true).parts, ['पहिली दहा वाजता.']);
  assert.deepEqual(splitSpeakable('Version 2.5 is out. Done', true).parts, ['Version 2.5 is out.', 'Done']);
});
