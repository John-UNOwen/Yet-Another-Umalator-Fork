/**
 * Evolved skills (rarity 6). In a career an outfit's awakening skill evolves once
 * the career meets that skill's conditions; it is never bought, and no other outfit
 * can get it. umalator-global/evolved-skills.json (generated from master.mdb by
 * build.mjs) names each one's outfit and the awakening skill it evolves from.
 *
 * skill_meta.json already puts an evolved skill in its base skill's group, so adding
 * one replaces the base skill like a gold replaces its white.
 */
import evolvedSkills from '../evolved-skills.json';
import skilldata from '../skill_data.json';

interface EvolvedSkill { outfit: string; base: string | null; rank: number }

const table = evolvedSkills as Record<string, EvolvedSkill>;

/**
 * True for an outfit's evolved skill, live on Global or not: rarity 6 with the
 * outfit's id in front (9 digits, starting with 1). Other rarity-6 skills, such as
 * the 4xxxxx scenario skills, are open to every uma.
 */
export function isEvolvedSkill(id: string): boolean {
	if (id in table) return true;
	return (skilldata as Record<string, { rarity: number }>)[id]?.rarity === 6 && /^1\d{8}$/.test(id);
}

/** The outfit an evolved skill belongs to, or undefined (also for evolved skills Global does not have yet). */
export function evolvedSkillOutfit(id: string): string | undefined {
	return table[id]?.outfit;
}

/**
 * Base skill → this outfit's evolution of it. A career evolves the base once it is
 * learned and the outfit's awakening rank and conditions are met; the optimizer
 * assumes they are, so buying the base races the evolution.
 */
export function evolutionsFor(outfitId: string | undefined): Map<string, string> {
	const out = new Map<string, string>();
	if (!outfitId) return out;
	for (const [id, e] of Object.entries(table)) if (e.outfit === outfitId && e.base) out.set(e.base, id);
	return out;
}

/** Whether an uma in this outfit can have the skill: every skill except another outfit's evolved ones. */
export function skillFitsOutfit(id: string, outfitId: string | undefined): boolean {
	if (!isEvolvedSkill(id)) return true;
	return !!outfitId && evolvedSkillOutfit(id) === outfitId;
}
