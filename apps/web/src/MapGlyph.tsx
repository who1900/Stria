import {
  ArrowLeftRight,
  ArrowUpRight,
  Building2,
  Coins,
  GitMerge,
  KeyRound,
  Layers2,
  LockKeyhole,
  MessageSquare,
  Network,
  RotateCcw,
  ShieldAlert,
  UsersRound,
  Waypoints,
} from 'lucide-react';
import type { MapSignalKind } from '../../../packages/core/map-signals';

const symbols = {
  exchange: Building2,
  swap: ArrowLeftRight,
  bridge: Waypoints,
  collateral: LockKeyhole,
  lending: KeyRound,
  multisig: UsersRound,
  staking: Coins,
  service: Network,
  risk: ShieldAlert,
  large: ArrowUpRight,
  noted: MessageSquare,
  return: RotateCcw,
  repeat: Layers2,
  mixed: GitMerge,
} satisfies Record<
  MapSignalKind | 'large' | 'noted' | 'return' | 'repeat' | 'mixed',
  typeof ArrowUpRight
>;

export function MapGlyph({ kind, size = 13 }: { kind: keyof typeof symbols; size?: number }) {
  const Icon = symbols[kind];
  return <Icon size={size} strokeWidth={1.8} aria-hidden="true" />;
}
