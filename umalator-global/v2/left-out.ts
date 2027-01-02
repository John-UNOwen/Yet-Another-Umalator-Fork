import skilldata from '../skill_data.json';
import { skillDisplayName } from './skill-name';

/** True when the app's Global skill table knows this id. A forced-position suffix is ignored. */
export function isKnownSkillId(id: string): boolean {
	const base = id.split('-')[0];
	return !! (skilldata as Record<string, unknown>)[base];
}

/** Display names of the ids the Global table lacks, deduplicated in input order. */
export function leftOutSkillNames(ids: Iterable<string | number>): string[] {
	const seen = new Set<string>();
	const names: string[] = [];
	for (const raw of ids) {
		const id = String(raw);
		const base = id.split('-')[0];
		if (seen.has(base) || isKnownSkillId(id)) continue;
		seen.add(base);
		names.push(skillDisplayName(base, base));
	}
	return names;
}

export function leftOutLabel(names: readonly string[]): string {
	return `${names.length} skill${names.length === 1 ? '' : 's'} left out`;
}

/** "2 skills left out: Foo, Bar", or an empty string when nothing was left out. */
export function leftOutSentence(names: readonly string[]): string {
	return names.length ? `${leftOutLabel(names)}: ${names.join(', ')}` : '';
}
