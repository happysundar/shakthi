// Lucide icon, tone, and optional pasted cover image per classroom.
const TONES = ['book', 'course', 'video', 'notes', 'folder'];
const TONE_LABELS = {
  book: 'Rust (Book)',
  course: 'Teal (Course)',
  video: 'Violet (Video)',
  notes: 'Amber (Notes)',
  folder: 'Blue (Topic)',
};
const ICON_CHOICES = [
  ['book-open', 'Book'],
  ['graduation-cap', 'Course'],
  ['bot', 'Agents / Bot'],
  ['brain', 'AI / Brain'],
  ['database', 'Database'],
  ['message-square-text', 'Context / Chat'],
  ['code-2', 'Code'],
  ['cpu', 'Systems / CPU'],
  ['layers', 'Architecture'],
  ['terminal', 'Terminal'],
  ['sparkles', 'Sparkles'],
  ['flower-2', 'Lotus'],
];
const SUGGESTED = [
  [/database|data|sql/i, 'database', 'book'],
  [/learn|course|study/i, 'graduation-cap', 'course'],
  [/agent|bot|auto/i, 'bot', 'book'],
  [/ai\b|ml\b|neural/i, 'brain', 'video'],
  [/llm|context|prompt|chat/i, 'message-square-text', 'notes'],
];
const FALLBACK = { icon: 'book-open', tone: 'book' };
const MAX_COVER_PX = 128;
const MAX_COVER_DATA_LEN = 200_000;

function suggestedStyle(name) {
  const match = SUGGESTED.find(([pattern]) => pattern.test(String(name || '')));
  return match ? { icon: match[1], tone: match[2] } : { ...FALLBACK };
}

function validCover(cover) {
  return typeof cover === 'string' &&
    /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(cover) &&
    cover.length <= MAX_COVER_DATA_LEN;
}

function classroomStyle(room) {
  const suggested = suggestedStyle(room?.name);
  const icon = typeof room?.icon === 'string' && room.icon ? room.icon : suggested.icon;
  const tone = TONES.includes(room?.tone) ? room.tone : suggested.tone;
  const cover = validCover(room?.cover) ? room.cover : null;
  return { icon, tone, cover };
}

function shrinkNativeImage(image) {
  if (!image || image.isEmpty?.()) return null;
  const { width = 0, height = 0 } = image.getSize?.() || {};
  let resized = image;
  if (width > MAX_COVER_PX || height > MAX_COVER_PX) {
    resized = width >= height
      ? image.resize({ width: MAX_COVER_PX, quality: 'better' })
      : image.resize({ height: MAX_COVER_PX, quality: 'better' });
  }
  const png = resized.toDataURL?.();
  if (validCover(png)) return png;
  const jpeg = resized.toJPEG?.(85);
  if (jpeg?.length) {
    const url = 'data:image/jpeg;base64,' + Buffer.from(jpeg).toString('base64');
    if (validCover(url)) return url;
  }
  return null;
}

function readClipboardCover(electron = require('electron')) {
  return shrinkNativeImage(electron.clipboard?.readImage?.());
}

module.exports = {
  classroomStyle,
  suggestedStyle,
  validCover,
  shrinkNativeImage,
  readClipboardCover,
  TONES,
  TONE_LABELS,
  ICON_CHOICES,
};
