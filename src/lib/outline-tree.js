// Assign PDF occurrence numbers before filtering so hiding a duplicate cannot
// change a sibling's identity, progress or expanded state.
function visibleOutline(roots, key, hidden = []) {
  const omitted = new Set(hidden);
  const order = [];
  function visit(nodes, prefix, parents) {
    const counts = new Map();
    const rows = [];
    for (const node of nodes) {
      const name = JSON.stringify([node.page, node.title]);
      const occurrence = (counts.get(name) || 0) + 1;
      counts.set(name, occurrence);
      const id = node.url || prefix + '/' + name + ':' + occurrence;
      if (omitted.has(id)) {
        rows.push(...visit(node.children, id, parents));
        continue;
      }
      const index = order.length;
      const linked = node.page || node.url;
      if (linked) order.push(id);
      const children = visit(node.children, id, linked ? [...parents, id] : parents);
      if (linked || children.length) rows.push({ node, id, children, index, parents });
    }
    return rows;
  }
  const tree = visit(roots, key, []);
  const before = row => order.slice(0, row.index).filter(id => !row.parents.includes(id));
  return { tree, before };
}

async function setHidden(explorer, room, key, ids) {
  const previous = room.hiddenOutlineEntries;
  const next = { ...previous };
  if (ids.length) next[key] = [...new Set([...(previous?.[key] || []), ...ids])];
  else delete next[key];
  room.hiddenOutlineEntries = next;
  try { await explorer.plugin.store.save(); }
  catch (error) {
    if (room.hiddenOutlineEntries === next) room.hiddenOutlineEntries = previous;
    throw error;
  }
  explorer.refresh(true);
}

function renderTree(host, roots, matches, context, renderEntry) {
  const { explorer, material: book, room, icon } = context;
  const { store } = explorer.plugin;
  const { tree, before } = visibleOutline(roots, book.key, room.hiddenOutlineEntries?.[book.key]);
  const draw = (parent, nodes) => {
    for (const row of nodes) {
      const { node, id, children } = row;
      const line = parent.createDiv({ cls: 'sh-bookmark-line' });
      const file = matches.get(node);
      let toggle;
      if (children.length) toggle = line.createEl('button', { cls: 'sh-bookmark-toggle' });
      if (node.page || node.url) renderEntry(line, { id, url: node.url, title: node.title, page: node.page, file, note: file?.path,
        outlineActions(action) {
          const hide = ids => setHidden(explorer, room, book.key, ids);
          action('Remove this', 'eye-off', () => hide([id]));
          const earlier = before(row);
          if (earlier.length) action('Hide everything before this chapter', 'list-minus', () => hide(earlier));
        },
      });
      if (!toggle) continue;
      const group = parent.createDiv({ cls: 'sh-bookmark-children' });
      toggle.dataset.shakthiControl = 'expand-' + id;
      const glyph = toggle.createSpan();
      if (!node.page && !node.url) toggle.createSpan({ text: node.title });
      const update = expanded => {
        group.hidden = !expanded;
        toggle.title = (expanded ? 'Collapse ' : 'Expand ') + node.title;
        toggle.setAttribute('aria-label', toggle.title);
        toggle.setAttribute('aria-expanded', String(expanded));
        icon(glyph, expanded ? 'chevron-down' : 'chevron-right');
        if (expanded && !group.childElementCount) draw(group, children);
      };
      update(room.expandedBookmarks?.includes(id) || false);
      toggle.onclick = () => explorer.run(async () => {
        const keys = new Set(room.expandedBookmarks);
        if (keys.has(id)) keys.delete(id);
        else keys.add(id);
        room.expandedBookmarks = [...keys];
        update(keys.has(id));
        await store.save();
      });
    }
  };
  draw(host, tree);
}

module.exports = { renderTree, visibleOutline, setHidden };
