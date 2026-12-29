# Editable translation prompts

The translation model is only one part of the reading experience. Literal word order, unresolved agency and unnecessarily formal diction can make otherwise accurate paragraphs difficult to read. Readers can edit translation instructions independently of the server’s model selection.

## Reference

Immersive Translate separates translation instructions from source input, supports template variables and offers selectable “AI experts” made from prompt configurations. Its public documentation also describes context and terminology inputs:

- [Official prompt guide](https://immersivetranslate.com/zh-Hans/docs/prompts/)
- [Official AI expert repository](https://github.com/immersive-translate/prompts)

These references inform the interaction pattern. LeafRead's templates and implementation are original; no expert prompts or provider-specific formats were copied.

## LeafRead behavior

Both **Me → AI connection** and the reader's AI settings provide a translation prompt editor, three editable starting points (Natural, Academic, Close to source), a Custom state and reset to default. Users can write instructions, term choices and examples in any language. The default asks for clear contemporary prose, faithful reasoning and terminology, natural sentence structure and modern Chinese instead of archaic or mechanical phrasing.

`{{to}}` and `{{from}}` expand once to the target and source languages. Book titles and nearby original passages remain separate reference data. The server validates structured translation batches and saves complete paragraphs. Reading chat and search term extraction use separate prompts.

The authenticated account API stores instructions in `User.translationPrompt`. Empty instructions use the default. The background worker preserves the prompt captured in the translation edition. The visible-paragraph path uses the current account prompt. Saved paragraphs and annotation anchors remain intact.

See [platform AI](deployment.md#platform-ai), [server translation](chapter-translations.md) and [native reading translation](native-translation.md).

## Validation boundary

Use Prisma generation, TypeScript compilation, production build and deployment readiness checks. Per project instructions, no unit, integration or E2E tests and no paid model requests are run. Translation quality and the interactive settings flow remain for the user to verify.
