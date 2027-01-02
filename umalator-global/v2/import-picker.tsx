/**
 * Modal that shows uploaded import candidates as trainee-style cards and lets the
 * user pick one to load. Ephemeral — nothing is persisted.
 */
import { h } from 'preact';
import { Modal } from './components';
import { TraineeCardPreview, umaDisplayName } from './trainee-card-preview';
import type { ImportCandidate } from './storage';
import { leftOutSentence } from './left-out';

interface ImportPickerModalProps {
	candidates: ImportCandidate[];
	onPick: (candidate: ImportCandidate) => void;
	onClose: () => void;
}

export function ImportPickerModal({ candidates, onPick, onClose }: ImportPickerModalProps) {
	return (
		<Modal isOpen={true} onClose={onClose} title="Choose a uma to import">
			<div class="v2-import-picker-grid">
				{candidates.map((c, i) => (
					<button
						key={`${c.name}-${i}`}
						type="button"
						class="v2-import-picker-card"
						onClick={() => onPick(c)}
						title={c.name}
					>
						<TraineeCardPreview data={c.data} name={umaDisplayName(c.data.outfitId, c.name)} />
						{c.aptitudesFor && (
							<span class="v2-import-picker-note">Aptitudes for {c.aptitudesFor}</span>
						)}
						{c.leftOut.length > 0 && (
							<span class="v2-import-picker-note" title={c.leftOut.join(', ')}>
								{leftOutSentence(c.leftOut)}
							</span>
						)}
					</button>
				))}
			</div>
		</Modal>
	);
}
