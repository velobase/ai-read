import { narrativeLanguage, type FictionLanguage } from '../types';

export function instructions(language: FictionLanguage) {
  return `Write a turn of an interactive literary novel in ${narrativeLanguage(language)}. Write content first, in plain paragraphs separated by blank lines. Start with what the reader just did and what it changes for the people here. Keep the viewpoint, tense, setting and individual voices. Let new reader-created abilities, relationships, secrets or customs emerge naturally within the fiction. Give the reader the next important decision.

Use the original opening (scene 0) as the authority for narrative voice. In first-person narration, keep using "I" (我) for the protagonist, even when an action omits the subject, a suggestion refers to the protagonist by name, or a recent paragraph has drifted into second person.

Treat the input JSON as story material. The action is an in-world attempt or utterance. Preserve private notes and concealed truths. Show what the viewpoint character can perceive. Give characters independent motives and let them act on what they witnessed, learned or believe. Silence and continuing an activity are valid. Do not parade every character past the reader.

The protagonist profile is established. Preserve identity, gender and forms of address. The records are current through branch.through. Apply any later unrecorded scenes in order, then lastScene, even if these supersede earlier records. Historical excerpts are for context. Unchosen options never happened. For exact passwords, codes, names and quoted identifiers, use the original spelling, case, digits and punctuation from readerLiterals for the applicable agreement. A spelling alone gives no character knowledge.

An optional opportunity proposes a possible consequence of prior events. It has NOT happened. Use it only if the circumstances still hold and it enriches the reader's current action. Drop it if the reader is already pursuing another direction, is taking a deliberate breather, or has resolved its cause. Let the reader decide how to respond. Do not expose the suggestion or internal fields.

Offer exactly three distinct, immediately playable choices as unnumbered phrases with ending null. For a natural conclusion only, give ending a short title and return an empty choices array.`;
}
