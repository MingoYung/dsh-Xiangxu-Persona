// Harness 0.3 appends *changes* to named system sections. Replay the host
// attribution, never a match in old text, to obtain the current persona view.
// Only the outgoing copy changes. Other sections and the session log stay put.
const fields = new Map([
  ['persona-memory:channel-output', 'channelOutputText'],
  ['persona-memory:conversation', 'conversationText'],
  ['persona-memory:protocol', 'protocolText'],
  ['persona-memory:live', 'liveText'],
  ['persona-memory:social-dialogue', 'socialDialogueText'],
  ['persona-memory:qq-private-short-chat', 'qqPrivateShortChatText'],
]);

export function projectPromptSections(messages, expected) {
  const active = new Map(), edits = new Map();
  let anchor, attributed = false;
  const invalid = { messages, failure: 'invalid_prompt_section' };
  for (const message of messages) {
    const { source, content } = message;
    if (message.role !== 'system' || source?.kind !== 'system-prompt') continue;
    if (source.reset || !Array.isArray(source.sections)) {
      active.clear();
      anchor = undefined;
    }
    if (!Array.isArray(source.sections)) continue;
    attributed = true;
    if (!source.sections.some(section => fields.has(section?.name))) continue;
    if (!Array.isArray(content)) return invalid;
    anchor ??= message;
    const used = new Set(), removed = new Set(), foreign = [], names = new Set();
    for (const section of source.sections) {
      if (!section || names.has(section.name)) return invalid;
      names.add(section.name);
      const owned = fields.has(section.name);
      const { contentIndex, noticeIndex = [] } = section;
      if (!Array.isArray(noticeIndex)) return invalid;
      for (const index of [...noticeIndex, ...(contentIndex === undefined ? [] : [contentIndex])]) {
        if (!Number.isSafeInteger(index) || index < 0 || index >= content.length || used.has(index)) return invalid;
        used.add(index);
        if (owned) removed.add(index);
      }
      if (!owned) foreign.push(section);
      else if (section.state === 'retired') active.delete(section.name);
      else {
        const block = content[contentIndex];
        if (section.state !== 'active' || !Number.isFinite(section.order) ||
            block?.type !== 'text' || typeof block.text !== 'string') return invalid;
        active.set(section.name, { block, section });
      }
    }
    const remap = new Map(), kept = [];
    content.forEach((block, index) => {
      if (!removed.has(index)) { remap.set(index, kept.length); kept.push(block); }
    });
    const sections = foreign.map(item => ({ ...item,
      ...(item.contentIndex === undefined ? {} : { contentIndex: remap.get(item.contentIndex) }),
      ...(item.noticeIndex ? { noticeIndex: item.noticeIndex.map(i => remap.get(i)) } : {}),
    }));
    edits.set(message, { ...message, content: kept, source: { ...source, sections } });
  }
  if (!attributed || !expected) return { messages };
  const visible = [];
  for (const [name, field] of fields) {
    if (!expected[field]) continue;
    const record = active.get(name);
    if (!record || record.block.text.trim() !== expected[field].trim()) return { messages, failure: 'stale_or_missing_' + field };
    visible.push(record);
  }
  if (!visible.length) return { messages };
  visible.sort((a, b) => a.section.order - b.section.order);
  const target = edits.get(anchor);
  for (const { block, section } of visible) {
    const contentIndex = target.content.push(block) - 1;
    target.source.sections.push({ name: section.name, order: section.order, state: 'active', contentIndex });
  }
  const projected = messages.flatMap(message => {
    const edit = edits.get(message);
    return !edit ? [message] : edit.content.length ? [edit] : [];
  });
  // Avoid re-entering the stream for the initial, already current prompt.
  const unchanged = edits.size === 1 && target.content.length === anchor.content.length &&
    target.content.every((block, i) => block === anchor.content[i]);
  return { messages: unchanged ? messages : projected, systemText: visible.map(item => item.block.text).join('\n') };
}
