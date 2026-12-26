import test from 'node:test';
import assert from 'node:assert/strict';
import { projectPromptSections } from '../adapters/dsh/compat/prompt-sections.js';
import { stagePersonaTools, bindPersonaTool } from '../adapters/dsh/compat/tool-step.js';

const text = value => ({ type: 'text', text: value });
const active = (name, order, contentIndex, noticeIndex) => ({ name: 'persona-memory:' + name, state: 'active',
  order, contentIndex, ...(noticeIndex ? { noticeIndex } : {}) });
const prompt = (values, sections, reset = false) => ({ role: 'system', source: { kind: 'system-prompt', sections, reset },
  content: values.map(text) });
const expected = { liveText: 'latest', qqPrivateShortChatText: 'private' };
const head = prompt(['old', 'private'], [active('live', 4, 0), active('qq-private-short-chat', 6, 1)]);
const delta = prompt(['notice', 'latest'], [active('live', 4, 1, [0])]);

test('0.3 assembles the latest live section before retained private guidance without mutating history', () => {
  const user = { role: 'user', content: 'original' };
  const messages = [head, user, delta], before = structuredClone(messages);
  const view = projectPromptSections(messages, expected);
  assert.equal(view.systemText, 'latest\nprivate');
  assert.equal(view.messages.length, 2);
  assert.equal(view.messages[1], user);
  assert.deepEqual(view.messages[0].content, [text('latest'), text('private')]);
  assert.deepEqual(messages, before);
  assert.equal(projectPromptSections(view.messages, expected).messages, view.messages);
});

test('0.3 preserves unrelated sections, notices and unclaimed blocks with correct indexes', () => {
  const foreign = { name: 'host', order: 0, state: 'active', contentIndex: 3, noticeIndex: [2] };
  const changed = prompt(['notice', 'latest', 'keep notice', 'keep', 'extra'], [...delta.source.sections, foreign]);
  const view = projectPromptSections([head, changed], expected);
  assert.deepEqual(view.messages[1].content.map(b => b.text), ['keep notice', 'keep', 'extra']);
  assert.deepEqual(view.messages[1].source.sections, [{ ...foreign, contentIndex: 1, noticeIndex: [0] }]);
});

test('0.3 old matches cannot satisfy a changed, retired, reset or missing current persona section', () => {
  const retired = prompt(['retired'], [{ name: 'persona-memory:live', state: 'retired', noticeIndex: [0] }]);
  const reset = prompt(['latest'], [active('live', 4, 0)], true);
  const other = prompt(['latest'], [{ name: 'host', order: 4, state: 'active', contentIndex: 0 }]);
  for (const seq of [[delta, head], [head, delta, retired], [head, reset], [other]]) {
    assert.match(projectPromptSections(seq, expected).failure, /^stale_or_missing_/);
  }
  const plain = projectPromptSections([head, reset], { liveText: 'latest' });
  assert.equal(plain.messages.length, 1);
  assert.deepEqual(plain.messages[0].content, [text('latest')]);
  assert.equal(plain.messages[0].source.reset, true);
});

test('0.3 rejects ambiguous attribution and drops private-only instructions on scope change', () => {
  const invalid = prompt(['latest'], [active('live', 4, 0, [0])]);
  assert.equal(projectPromptSections([invalid], expected).failure, 'invalid_prompt_section');
  const view = projectPromptSections([head, delta], { liveText: 'latest' });
  assert.deepEqual(view.messages[0].content, [text('latest')]);
});

test('legacy unsectioned request keeps its native representation and legacy validation', () => {
  const legacy = [{ role: 'system', source: { kind: 'system-prompt' }, content: [text('legacy')] }];
  assert.deepEqual(projectPromptSections(legacy, expected), { messages: legacy });
});

test('0.3 tool snapshots preserve declaration identity, scope and cleanup during delayed binding', () => {
  const entries = new Map();
  const agent = { ctx: { tools: { getAll: () => [...entries.values()], register(entry) {
    assert.equal(entries.has(entry.name), false);
    entries.set(entry.name, entry);
    return () => entries.delete(entry.name);
  } } } };
  const def = { name: 'memory_search' };
  const endActivation = stagePersonaTools(agent, [def]);
  const captured = entries.get(def.name);
  assert.equal(captured.execute({}, { agent }).code, 'INSTANCE_UNLOADED');
  const release = stagePersonaTools(agent, [def]);
  const unbind = bindPersonaTool(agent, def, ({ query }) => query);
  endActivation();
  assert.equal(entries.get(def.name), captured);
  assert.equal(captured.execute({ query: 'ok' }, { agent }), 'ok');
  assert.equal(captured.execute({}, { agent: {} }).code, 'INSTANCE_UNLOADED');
  release();
  unbind();
  assert.equal(entries.size, 0);
  assert.equal(captured.execute({}, { agent }).code, 'INSTANCE_UNLOADED');
});

test('failed registration releases only the staged definitions and permits clean activation', () => {
  let count = 0;
  const agent = { ctx: { tools: { getAll() {}, register({ name }) {
    if (name === 'conflict') throw Error('collision');
    count++;
    return () => { count--; };
  } } } };
  assert.throws(() => stagePersonaTools(agent, [{ name: 'one' }, { name: 'conflict' }]), /collision/);
  assert.equal(count, 0);
  const release = stagePersonaTools(agent, [{ name: 'one' }]);
  assert.equal(count, 1);
  release();
  release();
  assert.equal(count, 0);
});
