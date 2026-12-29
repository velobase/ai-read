BEGIN;

-- Only a production mobile submission is eligible. Existing jobs stay excluded.
ALTER TABLE public."StoryAction" ADD COLUMN "productionInstallationId" uuid;
ALTER TABLE public."TranslationChapter" ADD COLUMN "productionInstallationId" uuid;

COMMIT;
