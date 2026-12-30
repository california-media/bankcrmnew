import { useEffect, useState } from 'react';
import api from '../api/client';

// Card type names come from the admin-managed list (/public/card-types).
let cached = null;

export function loadCardTypeLabels() {
  cached ??= api.get('/public/card-types')
    .then(({ data }) => Object.fromEntries(data.map((t) => [t.key, t.label])))
    .catch(() => { cached = null; return {}; });
  return cached;
}

export const clearCardTypeLabels = () => { cached = null; };

export function useCardTypeLabels() {
  const [labels, setLabels] = useState({});
  useEffect(() => {
    let live = true;
    loadCardTypeLabels().then((l) => { if (live) setLabels(l); });
    return () => { live = false; };
  }, []);
  return labels;
}

// Until the list loads (or for a key not in it) 'rewards_lifestyle' reads 'Rewards Lifestyle'.
export const cardTypeLabel = (labels, key) => labels?.[key]
  || String(key || '').split('_').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

export const cardTypesOf = (card) => (card?.cardTypes?.length ? card.cardTypes : [card?.cardType].filter(Boolean));
