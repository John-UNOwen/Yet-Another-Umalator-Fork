import type { CourseAptitudeState } from '../../components/course-aptitudes';

/** What an import left out and the raw grades it kept, for the panel notice. */
export interface ImportedUmaMeta {
	leftOut: string[];
	aptitudes?: CourseAptitudeState;
}

const IMPORT_META = Symbol('importMeta');

/** Attach the notice data to the loaded uma. Symbols skip JSON and survive a spread. */
export function attachImportMeta<T extends object>(state: T, meta: ImportedUmaMeta): T {
	(state as any)[IMPORT_META] = meta;
	return state;
}

/** Read the metadata once, so a later load or swap of the same object does not replay it. */
export function takeImportMeta(state: object | null | undefined): ImportedUmaMeta | undefined {
	if (!state) return undefined;
	const holder = state as any;
	const meta = holder[IMPORT_META] as ImportedUmaMeta | undefined;
	if (meta) delete holder[IMPORT_META];
	return meta;
}
