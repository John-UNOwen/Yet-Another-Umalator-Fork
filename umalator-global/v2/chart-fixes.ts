import skillmeta from '../../skill_meta.json';
import { skillGroups } from './skill-chart-utils';

interface NetRates {
	winsGained?: number;
	winsLost?: number;
	firstRateBase?: number;
	firstRateSkill?: number;
}

export function hidesOwnedSkill(id: string, hasSkills: Map<string, string>): boolean {
	const groupId = (skillmeta as Record<string, { groupId?: string }>)[id]?.groupId;
	const owned = groupId ? hasSkills.get(groupId) : undefined;
	if (!owned) return false;
	if (owned === id) return true;
	const group = groupId ? skillGroups.get(groupId) : undefined;
	const ownedIndex = group?.indexOf(owned) ?? -1;
	const rowIndex = group?.indexOf(id) ?? -1;
	return ownedIndex >= 0 && rowIndex >= 0 && rowIndex <= ownedIndex;
}

export function winRateChangeOf(gs: NetRates): number {
	if (!Number.isFinite(gs.winsGained) || !Number.isFinite(gs.winsLost)) return NaN;
	return (gs.winsGained as number) - (gs.winsLost as number);
}

export function winRateChangeCell(gs: NetRates): { text: string; title: string } {
	const net = winRateChangeOf(gs);
	const pct = (rate: number | undefined) => Number.isFinite(rate) ? `${((rate as number) * 100).toFixed(1)}%` : '—';
	const rounded = (net * 100).toFixed(1);
	const shown = !Number.isFinite(net) ? '—' : Number(rounded) === 0 ? '0.0%' : `${net > 0 ? '+' : ''}${rounded}%`;
	const title = `Gained: ${pct(gs.winsGained)} · Lost: ${pct(gs.winsLost)} · 1st place ${pct(gs.firstRateBase)} → ${pct(gs.firstRateSkill)}`;
	return { text: shown, title };
}

export function noEffectText(n: number): string {
	return `No effect in ${n} race${n === 1 ? '' : 's'}`;
}

export function showsNoEffect(mean: number, ci95: readonly [number, number], n: number | undefined): boolean {
	if (!Number.isFinite(mean) || !(n && n > 0)) return false;
	if (!Number.isFinite(ci95[0]) || !Number.isFinite(ci95[1])) return false;
	const half = (ci95[1] - ci95[0]) / 2;
	return mean.toFixed(2).replace('-0.00', '0.00') === '0.00' && half.toFixed(2) === '0.00';
}
