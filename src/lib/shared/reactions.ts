// SHARED COMMENT REACTIONS
// The fixed set of reactions a person can add to a comment, shared by the schema CHECK, the Zod inputs and the UI.

// -- CONSTANTS -- //

/** The reactions in the order the picker shows them. Never free text. */
export const REACTIONS = ['👍', '❤️', '🎉', '👀', '✅', '👎'] as const;

/** A spoken name for each reaction, for the button labels and screen readers. */
export const REACTION_NAMES: Record<Reaction, string> = {
	'👍': 'Thumbs up',
	'❤️': 'Heart',
	'🎉': 'Party',
	'👀': 'Eyes',
	'✅': 'Check',
	'👎': 'Thumbs down'
};

// -- TYPES -- //

export type Reaction = (typeof REACTIONS)[number];

/** One reaction on one comment, as the page and the API return it. */
export type ReactionSummary = {
	emoji: Reaction;
	count: number;
	/** True when the person reading reacted with it. */
	mine: boolean;
	/** The names of the people who reacted, for the hover text. */
	names: string[];
};

// -- FUNCTIONS -- //

export const isReaction = (value: string): value is Reaction =>
	(REACTIONS as readonly string[]).includes(value);
