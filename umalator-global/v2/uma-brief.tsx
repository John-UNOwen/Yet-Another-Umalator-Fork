/**
 * Compact line naming a pane's uma: portrait, name, running style, five stats.
 *
 * Licensed under GPL-3.0-or-later
 */
import { h } from 'preact';
import { useMemo } from 'preact/hooks';
import icons from '../../icons.json';
import { BASE_PATH, resolveBase } from '../../components/base-path';
import { randomMobIconUrl } from './icon-urls';
import { umaDisplayName } from './trainee-card-preview';
import { STRATEGY_LABELS, type UmaState } from './uma-panel';

interface UmaBriefProps {
	uma: UmaState;
	onEdit: () => void;
}

export function UmaBrief({ uma, onEdit }: UmaBriefProps) {
	const portrait = useMemo(() => {
		if (!uma.outfitId) return randomMobIconUrl();
		return resolveBase((icons as Record<string, string>)[uma.outfitId]) || randomMobIconUrl();
	}, [uma.outfitId]);
	const name = umaDisplayName(uma.outfitId, 'Uma 1');
	const style = STRATEGY_LABELS[uma.strategy] ?? uma.strategy;
	const stats = [
		{ key: 'speed', label: 'Speed', icon: 0, value: uma.speed },
		{ key: 'stamina', label: 'Stamina', icon: 1, value: uma.stamina },
		{ key: 'power', label: 'Power', icon: 2, value: uma.power },
		{ key: 'guts', label: 'Guts', icon: 3, value: uma.guts },
		{ key: 'wisdom', label: 'Wit', icon: 4, value: uma.wisdom },
	];
	const summary = `Uma 1: ${name}, ${style}, ${stats.map((s) => `${s.label} ${s.value}`).join(', ')}.`;
	return (
		<button type="button" class="v2-uma-brief" onClick={onEdit} title="Edit this uma" aria-label={summary}>
			<img src={portrait} alt="" class="v2-uma-brief-portrait" loading="lazy" />
			<span class="v2-uma-brief-name">{name}</span>
			<span class="v2-uma-brief-style">{style}</span>
			<span class="v2-uma-brief-stats">
				{stats.map((s) => (
					<span class="v2-uma-brief-stat" key={s.key}>
						<img src={`${BASE_PATH}/icons/status_0${s.icon}.png`} alt="" />
						<span>{s.value}</span>
					</span>
				))}
			</span>
		</button>
	);
}
