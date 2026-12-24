/** What the parts of the published page share: the wallet, the one change under way, and the questions to ask again after it. */

import { useEffect } from 'react';

import type { ChangeEnd, OnStage } from '../lib/stellar/change.ts';

import type { Doing } from './pass-words.ts';
import type { WalletSeen } from './wallet-seen.ts';
import type { ChangeWait } from './wallet-wait.ts';

export type Again = () => Promise<unknown>;

export type PassDesk = {
  readonly wallet: WalletSeen;
  /** A change is under way, or one may still go through: every button for a change rests. */
  readonly busy: boolean;
  /**
   * Starts a change. How it ends is told under the panel, not beside its button:
   * after a change the panel shows the pass's new state, so the button is often gone.
   */
  readonly press: (doing: Doing, work: (onStage: OnStage) => Promise<ChangeEnd>, done: string) => void;
  /** The steps of `doing` while it is the change under way. */
  readonly waitOf: (doing: Doing) => ChangeWait | null;
  /** Keeps a question to ask again after each change; answers how to forget it. */
  readonly keepAsking: (again: Again) => () => void;
};

/** Asks `again` after each change on the page, for as long as this part is drawn. */
export function useAskedAgain({ keepAsking }: Pick<PassDesk, 'keepAsking'>, again: Again): void {
  useEffect(() => keepAsking(again), [keepAsking, again]);
}
