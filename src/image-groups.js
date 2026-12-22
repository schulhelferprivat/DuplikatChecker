import { countBits } from './image-features.js';

const MIN_CONTENT_CELLS = 12;
const MIN_GLOBAL_DEVIATION = 15;
const FULL_COVERAGE = 0.95;
const MIN_INDIVIDUAL_CELLS = 4;
const MIN_INDIVIDUAL_SHARE = 0.01;
const COMMON_PERSON_COUNT = 4;
const COMMON_PERSON_SHARE = 1 / 3;
const MIN_PARTNER_AGREEMENT = 0.5;

export const PAIR_STATUS = Object.freeze({
  NONE: 'none',
  DIFFERENT: 'different',
  SAME: 'same',
  PERSPECTIVE: 'perspective',
});

export const MATCH_LEVEL = Object.freeze({ STRONG: 'strong', WEAK: 'weak' });

export const WEAK_REASON = Object.freeze({
  COMMON: 'common',
  LOW_CONTENT: 'low-content',
  PERSPECTIVE: 'perspective',
});

export function countCells(cells) {
  return cells.reduce((sum, value) => sum + countBits(value), 0);
}

function getCommonPartnerCount(images) {
  const personCount = new Set(images.map((image) => image.person)).size;
  return Math.max(COMMON_PERSON_COUNT, Math.ceil(personCount * COMMON_PERSON_SHARE)) - 1;
}

function findCommonImages(images, pairs) {
  const partners = new Map(images.map((image) => [image.id, new Set()]));
  const persons = new Map(images.map((image) => [image.id, image.person]));
  pairs.filter(({ status }) => status === PAIR_STATUS.SAME).forEach(({ a, b }) => {
    partners.get(a).add(persons.get(b));
    partners.get(b).add(persons.get(a));
  });
  const required = getCommonPartnerCount(images);
  return new Set(images.map(({ id }) => id).filter((id) => partners.get(id).size >= required));
}

function findCommonCells(images, pairs) {
  const required = getCommonPartnerCount(images);
  const agreements = new Map(images.map((image) => [image.id, new Map()]));
  const persons = new Map(images.map((image) => [image.id, image.person]));
  const addAgreement = (id, person, cells) => {
    const byPerson = agreements.get(id);
    const known = byPerson.get(person);
    if (known) cells.forEach((value, index) => { known[index] |= value; });
    else byPerson.set(person, cells.slice());
  };
  pairs.forEach(({ a, b, agreedA, agreedB }) => {
    if (!agreedA || !agreedB) return;
    addAgreement(a, persons.get(b), agreedA);
    addAgreement(b, persons.get(a), agreedB);
  });
  return new Map([...agreements].map(([id, byPerson]) => {
    const sets = [...byPerson.values()];
    const common = new Uint8Array(sets[0]?.length || 0);
    for (let index = 0; index < common.length * 8; index += 1) {
      const count = sets.reduce((sum, cells) => sum + ((cells[index >> 3] >> (index & 7)) & 1), 0);
      if (count >= required) common[index >> 3] |= 1 << (index & 7);
    }
    return [id, common];
  }));
}

function countIndividualCells(cells, common) {
  return countCells(cells.map((value, index) => value & ~common[index]));
}

function ratePair(pair, images, commonImages, commonCells) {
  if (pair.status === PAIR_STATUS.PERSPECTIVE) return { level: MATCH_LEVEL.WEAK, reason: WEAK_REASON.PERSPECTIVE };
  if (pair.status !== PAIR_STATUS.SAME) return null;
  const contentCells = Math.min(countCells(pair.cellsA), countCells(pair.cellsB));
  if (contentCells < MIN_CONTENT_CELLS) {
    const hasStructure = pair.coveredArea >= FULL_COVERAGE
      && Math.min(images.get(pair.a).deviation, images.get(pair.b).deviation) >= MIN_GLOBAL_DEVIATION;
    return hasStructure ? { level: MATCH_LEVEL.STRONG } : { level: MATCH_LEVEL.WEAK, reason: WEAK_REASON.LOW_CONTENT };
  }
  if (commonImages.has(pair.a) && commonImages.has(pair.b)) return { level: MATCH_LEVEL.WEAK, reason: WEAK_REASON.COMMON };
  const individualCells = Math.min(
    countIndividualCells(pair.cellsA, commonCells.get(pair.a)),
    countIndividualCells(pair.cellsB, commonCells.get(pair.b))
  );
  return individualCells >= Math.max(MIN_INDIVIDUAL_CELLS, contentCells * MIN_INDIVIDUAL_SHARE)
    ? { level: MATCH_LEVEL.STRONG }
    : { level: MATCH_LEVEL.WEAK, reason: WEAK_REASON.COMMON };
}

function getPairKey(a, b) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function collectConnectedGroups(images, pairs) {
  const parent = new Map(images.map((image) => [image.id, image.id]));
  const find = (id) => {
    let current = id;
    while (parent.get(current) !== current) {
      parent.set(current, parent.get(parent.get(current)));
      current = parent.get(current);
    }
    return current;
  };
  pairs.forEach(({ a, b }) => parent.set(find(b), find(a)));
  const groups = new Map();
  images.forEach(({ id }) => {
    const root = find(id);
    if (groups.has(root)) groups.get(root).push(id);
    else groups.set(root, [id]);
  });
  return [...groups.values()].filter((ids) => ids.length > 1);
}

function createNeighbours(pairs) {
  const neighbours = new Map();
  const connect = (from, to) => {
    if (!neighbours.has(from)) neighbours.set(from, new Set());
    neighbours.get(from).add(to);
  };
  pairs.forEach(({ a, b }) => {
    connect(a, b);
    connect(b, a);
  });
  return neighbours;
}

function dropContradictoryPairs(weakPairs, isCompatible) {
  const commonPairs = weakPairs.filter(({ rating }) => rating.reason === WEAK_REASON.COMMON);
  const contradictory = new Set();
  createNeighbours(commonPairs).forEach((partners, id) => {
    const list = [...partners];
    let compatible = 0;
    let total = 0;
    for (let first = 0; first < list.length - 1; first += 1) {
      for (let second = first + 1; second < list.length; second += 1) {
        total += 1;
        if (isCompatible(list[first], list[second])) compatible += 1;
      }
    }
    if (total && compatible / total < MIN_PARTNER_AGREEMENT) contradictory.add(id);
  });
  return weakPairs.filter(({ a, b, rating }) => (
    rating.reason !== WEAK_REASON.COMMON || (!contradictory.has(a) && !contradictory.has(b))
  ));
}

function collectCompleteGroups(pairs, isCompatible) {
  const neighbours = createNeighbours(pairs);
  const remaining = new Set([...neighbours.keys()].sort((a, b) => neighbours.get(b).size - neighbours.get(a).size || a - b));
  const groups = [];
  while (remaining.size) {
    const [seed] = remaining;
    remaining.delete(seed);
    const group = [seed];
    remaining.forEach((candidate) => {
      if (!group.some((id) => neighbours.get(candidate).has(id))) return;
      if (!group.every((id) => isCompatible(candidate, id))) return;
      group.push(candidate);
      remaining.delete(candidate);
    });
    if (group.length > 1) groups.push(group);
  }
  return groups;
}

function getGroupReason(ids, weakPairs) {
  const members = new Set(ids);
  const reasons = new Set(weakPairs
    .filter(({ a, b }) => members.has(a) && members.has(b))
    .map(({ rating }) => rating.reason));
  return [WEAK_REASON.COMMON, WEAK_REASON.PERSPECTIVE, WEAK_REASON.LOW_CONTENT].find((reason) => reasons.has(reason));
}

export function groupSimilarImages(images, pairs) {
  const imagesById = new Map(images.map((image) => [image.id, image]));
  const commonImages = findCommonImages(images, pairs);
  const commonCells = findCommonCells(images, pairs);
  const rated = pairs
    .map((pair) => ({ a: pair.a, b: pair.b, rating: ratePair(pair, imagesById, commonImages, commonCells) }))
    .filter(({ rating }) => rating);
  const matched = new Set(rated.map(({ a, b }) => getPairKey(a, b)));
  const isCompatible = (a, b) => imagesById.get(a).person === imagesById.get(b).person || matched.has(getPairKey(a, b));
  const strongGroups = collectConnectedGroups(images, rated.filter(({ rating }) => rating.level === MATCH_LEVEL.STRONG));
  const strongGroupOf = new Map(strongGroups.flatMap((ids, index) => ids.map((id) => [id, index])));
  const weakPairs = dropContradictoryPairs(
    rated.filter(({ rating }) => rating.level === MATCH_LEVEL.WEAK),
    isCompatible
  ).filter(({ a, b }) => !strongGroupOf.has(a) || strongGroupOf.get(a) !== strongGroupOf.get(b));
  const weakGroups = collectCompleteGroups(weakPairs, isCompatible);
  const sortIds = (ids) => ids.slice().sort((a, b) => a - b);
  return [
    ...strongGroups.map((ids) => ({ ids: sortIds(ids), level: MATCH_LEVEL.STRONG, reason: null })),
    ...weakGroups.map((ids) => ({ ids: sortIds(ids), level: MATCH_LEVEL.WEAK, reason: getGroupReason(ids, weakPairs) })),
  ];
}
