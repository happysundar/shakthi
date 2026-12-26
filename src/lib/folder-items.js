function directChildren(folder) {
  return [...(folder?.children || [])].sort((a, b) =>
    Number(Array.isArray(b.children)) - Number(Array.isArray(a.children)) ||
    a.path.localeCompare(b.path, undefined, { numeric: true }));
}

function describeFile(path) {
  const file = path.split('/').pop();
  const ext = file.match(/\.([^.]+)$/)?.[1].toLowerCase();
  const kinds = new Map([
    ['md', ['notebook-pen', 'Note']], ['pdf', ['book-open', 'PDF']],
    ['canvas', ['panels-top-left', 'Canvas']],
  ]);
  const [icon, type] = kinds.get(ext) || (/^(mp4|mov|webm|mkv|m4v|ogv)$/.test(ext)
    ? ['circle-play', 'Video · ' + ext.toUpperCase()]
    : /^(mp3|m4a|wav|flac|ogg|aac)$/.test(ext)
      ? ['volume-2', 'Audio · ' + ext.toUpperCase()]
      : ['file', ext?.toUpperCase() || 'File']);
  return { icon, type, name: (icon === 'file' ? file : file.slice(0, -ext.length - 1)).replaceAll('_', ' ') };
}

module.exports = { directChildren, describeFile };
