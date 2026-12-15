/**
 * The uma build the app edits and stores (Uma 1, Uma 2, saved builds, team
 * runners), kept apart from the uma panel so data code and tests can import it
 * without the UI.
 *
 * Licensed under GPL-3.0-or-later
 */

export type Aptitude = 'S' | 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G';
export type Strategy = 'Nige' | 'Senkou' | 'Sasi' | 'Oikomi' | 'Oonige';
export type Mood = -2 | -1 | 0 | 1 | 2;

export interface UmaState {
	outfitId: string;
	starCount: number;
	uniqueLv: number;
	/** Game rating (rank_score) of the trained uma this was loaded from, if it came from the
	 *  Umas roster tab. Display-only: the sim ignores it. */
	rosterRating?: number;
	/** The career's Fast Learner condition: every skill costs 10% less. */
	fastLearner?: boolean;
	speed: number;
	stamina: number;
	power: number;
	guts: number;
	wisdom: number;
	strategy: Strategy;
	distanceAptitude: Aptitude;
	surfaceAptitude: Aptitude;
	strategyAptitude: Aptitude;
	mood: Mood;
	skills: string[];
	forcedSkillPositions: Record<string, string>;
}

// Default state
export const defaultUmaState: UmaState = {
	outfitId: '',
	starCount: 3,
	uniqueLv: 1,
	speed: 1500,
	stamina: 1000,
	power: 1200,
	guts: 600,
	wisdom: 1200,
	strategy: 'Senkou',
	distanceAptitude: 'S',
	surfaceAptitude: 'A',
	strategyAptitude: 'A',
	mood: 2,
	skills: [],
	forcedSkillPositions: {},
};
