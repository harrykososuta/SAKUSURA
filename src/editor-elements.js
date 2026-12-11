const shapeKey = shape => `shape:${shape.id}`;
const nodeKey = node => node?.image ? `block:${node.image}` : node?.bind && node.bind !== 'title' ? `block:${node.bind}` : null;
export const TEMPLATE_LAYER = 'template';

export function canvasLayerKeys(slide) {
  const children = slide.document?.tree?.children;
  const content = slide.document?.freeform === true ? (Array.isArray(children) ? children.map(nodeKey).filter(Boolean) : []) : [TEMPLATE_LAYER];
  const shapes = Array.isArray(slide.shapes) ? slide.shapes.filter(shape => typeof shape?.id === 'string').map(shapeKey) : [];
  return [...content, ...shapes];
}

export function canvasLayerOrder(slide) {
  const keys = canvasLayerKeys(slide);
  const saved = slide.elementOrder ?? [];
  const remaining = new Set(keys);
  return [...saved.filter(key => remaining.delete(key)), ...remaining];
}

export function moveCanvasLayers(slide, keys, front) {
  const current = canvasLayerOrder(slide);
  const moving = current.filter(key => keys.has(key));
  const rest = current.filter(key => !keys.has(key));
  const order = front ? [...rest, ...moving] : [...moving, ...rest];
  if (order.every((key, index) => key === current[index])) return;
  slide.elementOrder = order;
}

export function duplicateCanvasElements(slide, keys, dx, dy) {
  const sourceKeys = canvasLayerOrder(slide).filter(key => keys.has(key));
  const used = new Set([...slide.blocks, ...(slide.shapes ?? []), ...(slide.people ?? [])].map(item => item.id));
  const copies = [];
  const cues = new Map(slide.cues.map(cue => [cue.target, cue]));
  for (const key of sourceKeys) {
    const [kind, id] = key.split(':');
    let number = 1;
    const prefix = kind === 'shape' ? 'shape-' : 'copy-';
    while (used.has(`${prefix}${number}`)) number++;
    const nextId = `${prefix}${number}`, nextKey = `${kind}:${nextId}`;
    used.add(nextId);
    if (kind === 'shape') {
      const shape = structuredClone(slide.shapes.find(item => item.id === id));
      slide.shapes.push({ ...shape, id: nextId, x: shape.x + dx, y: shape.y + dy });
    } else {
      const block = structuredClone(slide.blocks.find(item => item.id === id));
      const root = slide.document.tree.children;
      const node = structuredClone(root.find(item => nodeKey(item) === key));
      if (node.image) {
        node.image = nextId;
        block.image.file ??= `${slide.id}-${id}.png`;
      } else node.bind = nextId;
      slide.blocks.push({ ...block, id: nextId });
      root.push(node);
      slide.placement ??= {};
      const placement = slide.placement[key] ?? {};
      slide.placement[nextKey] = { ...placement, x: (placement.x ?? 0) + dx, y: (placement.y ?? 0) + dy };
    }
    if (cues.has(id)) slide.cues.push({ ...cues.get(id), target: nextId });
    if (slide.formatting?.[key]) slide.formatting[nextKey] = structuredClone(slide.formatting[key]);
    for (const [path, entry] of Object.entries(slide.textRanges ?? {})) {
      if (path.startsWith(`${key}.`)) slide.textRanges[`${nextKey}${path.slice(key.length)}`] = structuredClone(entry);
    }
    copies.push([key, nextKey]);
  }
  slide.cues.sort((a, b) => a.at - b.at);
  if (slide.elementOrder || (slide.document?.freeform && copies.length)) {
    const copiedKeys = new Set(copies.map(([, key]) => key));
    slide.elementOrder = [...canvasLayerOrder(slide).filter(key => !copiedKeys.has(key)), ...copiedKeys];
  }
  return copies;
}

// Return a copy so a deletion can be validated before it enters undo history.
export function withoutSlideElement(slide, key) {
  const copy = structuredClone(slide), removed = new Set();
  if (key.startsWith('shape:')) {
    const id = key.slice(6);
    if (!copy.shapes?.some(shape => shape.id === id)) return null;
    copy.shapes = copy.shapes.filter(shape => shape.id !== id);
    if (!copy.shapes.length) delete copy.shapes;
    removed.add(id);
  } else if (key.startsWith('block:')) {
    const id = key.slice(6);
    if (!copy.blocks.some(block => block.id === id)) return null;
    removed.add(id);
    if (copy.layout === 'document') {
      const collect = node => {
        if (!node || typeof node === 'string') return;
        if (node.bind === 'title') throw new Error('見出しを含む要素は削除できません。');
        if (node.bind) removed.add(node.bind);
        if (node.image) removed.add(node.image);
        (node.children ?? []).forEach(collect);
      };
      const find = node => {
        if (!node || typeof node === 'string') return;
        if (node.bind === id || node.image === id) collect(node);
        else (node.children ?? []).forEach(find);
      };
      find(copy.document.tree);
      const members = node => {
        if (!node || typeof node === 'string') return [];
        return [node.bind && node.bind !== 'title' ? node.bind : node.image, ...(node.children ?? []).flatMap(members)].filter(Boolean);
      };
      const prune = (node, keepEmpty = false) => {
        if (typeof node === 'string') return node;
        if (removed.has(node.bind) || removed.has(node.image)) return null;
        const hadChildren = node.children?.length;
        if (node.children) node.children = node.children.map(child => prune(child)).filter(child => child !== null);
        // Removing the last item also removes its empty frame/decorations.
        if (node.reveal && removed.has(node.reveal)) {
          const target = members(node)[0];
          if (!target) return null;
          node.reveal = target;
        }
        if (!keepEmpty && hadChildren && !node.children.some(child => typeof child !== 'string' || child.trim())) return null;
        return node;
      };
      copy.document.tree = prune(copy.document.tree, copy.document.freeform === true);
    }
    copy.blocks = copy.blocks.filter(block => !removed.has(block.id));
  } else if (key === 'note' && copy.note) {
    delete copy.note; removed.add('note');
  } else if (key === 'image' && copy.image) {
    delete copy.image;
  } else return null;

  copy.cues = copy.cues.filter(cue => !removed.has(cue.target));
  if (copy.formatting) {
    delete copy.formatting[key];
    for (const id of removed) delete copy.formatting[`block:${id}`];
    if (!Object.keys(copy.formatting).length) delete copy.formatting;
  }
  if (copy.textRanges) {
    for (const path of Object.keys(copy.textRanges)) {
      const owner = path.split('.')[0];
      if (owner === key || (key === 'note' && path === 'slide.note')
        || (owner.startsWith('block:') && removed.has(owner.slice(6)))) delete copy.textRanges[path];
    }
    if (!Object.keys(copy.textRanges).length) delete copy.textRanges;
  }
  if (copy.elementOrder) {
    const keys = new Set(canvasLayerKeys(copy));
    copy.elementOrder = copy.elementOrder.filter(element => keys.has(element));
    if (!copy.elementOrder.some(key => key !== TEMPLATE_LAYER)) delete copy.elementOrder;
  }
  if (copy.placement) {
    delete copy.placement[key];
    for (const id of removed) delete copy.placement[`block:${id}`];
    if (!Object.keys(copy.placement).length) delete copy.placement;
  }
  const a = copy.animation;
  if (a) {
    if (a.targets) a.targets = a.targets.filter(id => !removed.has(id));
    if (a.blockedTargets) a.blockedTargets = a.blockedTargets.filter(id => !removed.has(id));
    if (a.verdicts) a.verdicts = a.verdicts.filter(item => !removed.has(item.target));
    if (a.links) {
      const destinations = (a.targets ?? copy.blocks.map(b => b.id)).slice(1);
      a.links = a.links.filter(item => destinations.includes(item.target));
    }
    if (a.type === 'flow' && a.targets.length < 2) copy.animation = { type: 'none' };
    if (a.type === 'limit' && copy.max === undefined && copy.blocks.length) a.limit = Math.min(a.limit, Math.max(...copy.blocks.map(b => b.value)));
  }
  return copy;
}
