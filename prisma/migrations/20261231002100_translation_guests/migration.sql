BEGIN;

-- Derive the account for both existing rows and writers that send only userId.
-- Guest owners have no User record. Account deletion still removes all editions.
ALTER TABLE public."TranslationEdition"
    ADD COLUMN "accountId" text GENERATED ALWAYS AS (
        CASE WHEN "userId" NOT LIKE 'guest:%' THEN "userId" END
    ) STORED,
    DROP CONSTRAINT "TranslationEdition_userId_fkey";
ALTER TABLE public."TranslationEdition"
    ADD CONSTRAINT "TranslationEdition_accountId_fkey" FOREIGN KEY ("accountId")
    REFERENCES public."User"(id) ON DELETE CASCADE ON UPDATE NO ACTION;
CREATE INDEX "TranslationEdition_accountId_idx" ON public."TranslationEdition" ("accountId");
CREATE UNIQUE INDEX "TranslationEdition_id_userId_key" ON public."TranslationEdition" (id, "userId");

-- A selection must belong to its edition's owner. Deletion cascades via the edition.
ALTER TABLE public."TranslationSelection"
    DROP CONSTRAINT "TranslationSelection_userId_fkey",
    DROP CONSTRAINT "TranslationSelection_editionId_fkey",
    ADD CONSTRAINT "TranslationSelection_editionId_userId_fkey" FOREIGN KEY ("editionId", "userId")
    REFERENCES public."TranslationEdition"(id, "userId") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE OR REPLACE TRIGGER outreach_translated AFTER UPDATE OF state ON public."TranslationEdition"
    FOR EACH ROW WHEN (NEW."accountId" IS NOT NULL AND OLD.state IS DISTINCT FROM NEW.state
                        AND NEW.state IN ('ready', 'error'))
    EXECUTE FUNCTION public.outreach_business_event();

COMMIT;
