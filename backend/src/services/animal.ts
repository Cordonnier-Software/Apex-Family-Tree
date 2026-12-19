import { AnimalRepository, composeStintText } from '../repositories/AnimalRepository.js';
import { RelationshipService } from './relationship.js';
import { deriveArchiveDate } from '../utils/archiveDate.js';
import { ANIMAL_SEXES } from '../types/animal.js';
import type {
  AnimalKeeper,
  AnimalRecord,
  CreateAnimalInput,
  KeeperInput,
  UpdateAnimalInput,
  UpdateKeeperInput,
} from '../types/animal.js';

export class AnimalValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnimalValidationError';
  }
}

/**
 * Companion animals (#50).
 *
 * Validation lives here rather than in CHECK constraints: migration 178 needed
 * two table rebuilds because of a CHECK list, and a new sex or a species list
 * should be a code change, not a third.
 */
export class AnimalService {
  constructor(
    private repository = new AnimalRepository(),
    private relationships = new RelationshipService(),
  ) {}

  private checkFields(data: UpdateAnimalInput): void {
    if (data.title !== undefined && !data.title.trim()) {
      throw new AnimalValidationError('name is required');
    }
    if (data.sex !== undefined && data.sex !== null && !ANIMAL_SEXES.includes(data.sex)) {
      throw new AnimalValidationError(`sex must be one of ${ANIMAL_SEXES.join(', ')}`);
    }
    if (data.cover_artifact_id) {
      if (!this.repository.isLiveArtifact(data.cover_artifact_id)) {
        throw new AnimalValidationError('cover_artifact_id is not an artifact');
      }
    }
  }

  create(data: CreateAnimalInput): AnimalRecord {
    this.checkFields(data);
    return this.repository.create(data);
  }

  update(id: string, data: UpdateAnimalInput): AnimalRecord | undefined {
    this.checkFields(data);
    return this.repository.update(id, data);
  }

  /**
   * Start a stint: one companion_of edge with exactly one keeper.
   *
   * The role contract accepts a person keeper or a 'relationship' keeper, and
   * would accept one of each on the same edge. The one-keeper rule, and that
   * a 'relationship' keeper is a family union rather than any relationship,
   * are enforced here.
   *
   * The same animal and keeper may have several stints (with Mom, away, back
   * with Mom), so a second link to the same keeper is allowed.
   */
  addKeeper(animalId: string, input: KeeperInput): AnimalKeeper {
    if (!this.repository.findById(animalId)) throw new AnimalValidationError('animal not found');
    const kind = this.repository.keeperKind(input.keeper_id);
    if (!kind) throw new AnimalValidationError('keeper must be a person or a family');

    const from = deriveArchiveDate(input.from);
    const to = deriveArchiveDate(input.to);

    const relationship = this.relationships.create({
      relationship_type_code: 'companion_of',
      label: input.label ?? null,
      date_text: composeStintText(from.text, to.text),
      date_start: from.start,
      date_end: to.end ?? to.start,
      date_precision: from.precision,
      date_qualifier: from.qualifier,
      notes: input.notes ?? null,
      created_by: input.created_by ?? null,
      members: [
        { object_id: animalId, role: 'animal', sort_order: 0 },
        { object_id: input.keeper_id, role: 'keeper', sort_order: 1 },
      ],
    });

    return this.repository.findKeeperLink(animalId, relationship.id)!;
  }

  updateKeeper(animalId: string, linkId: string, data: UpdateKeeperInput): AnimalKeeper | undefined {
    const current = this.repository.findKeeperLink(animalId, linkId);
    if (!current) return undefined;
    this.repository.updateKeeperLink(linkId, data, current);
    return this.repository.findKeeperLink(animalId, linkId);
  }
}
