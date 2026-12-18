import { mergePlural, store } from '../core/store.ts';
import { toast } from './dom.ts';

// The selection waiting for a second Merge (button or Ctrl+M). Kept here so a quick bar rebuild keeps it.
let armedKey = '';
let armedTimer = 0;

export const isMergeArmed = (ids: string[]) => armedKey !== '' && armedKey === ids.join(',');

/** Merges the blocks, asking for a second press first when other blocks' details would be removed. */
export function runMerge(ids: string[], again: string) {
  const check = store.mergeCheck(ids);
  const key = ids.join(',');
  clearTimeout(armedTimer);
  document.querySelectorAll('.quick-bar__btn.is-armed').forEach((el) => el.classList.remove('is-armed'));
  if (!check.ok) { armedKey = ''; toast(check.reason); return; }
  if (check.lostDetails.length && armedKey !== key) {
    armedKey = key;
    document.querySelector('.quick-bar__btn[data-merge]')?.classList.add('is-armed');
    toast(`${store.mergeQuestion(ids)} ${again}`, 3000);
    armedTimer = window.setTimeout(() => {
      armedKey = '';
      document.querySelector('.quick-bar__btn[data-merge]')?.classList.remove('is-armed');
    }, 3000);
    return;
  }
  armedKey = '';
  if (store.mergeSelection()) toast(`Merged ${check.removedIds.length + 1} ${mergePlural(check.block.type)}`);
}
