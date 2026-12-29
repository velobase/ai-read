BEGIN;

CREATE SCHEMA IF NOT EXISTS public;

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;

-- Accounts and sessions

CREATE TABLE public."User" (
    id text NOT NULL,
    name text,
    email text NOT NULL,
    "emailVerified" timestamp(3) without time zone,
    image text,
    bio text DEFAULT ''::text NOT NULL,
    color text DEFAULT '#77a98c'::text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    preferences jsonb DEFAULT '{}'::jsonb NOT NULL,
    "preferencesMutation" text,
    "preferencesVersion" integer DEFAULT 0 NOT NULL,
    "isAdmin" boolean DEFAULT false NOT NULL,
    "translationPrompt" text DEFAULT ''::text NOT NULL,
    CONSTRAINT "User_pkey" PRIMARY KEY (id)
);

CREATE TABLE public."Account" (
    id text NOT NULL,
    "userId" text NOT NULL,
    type text NOT NULL,
    provider text NOT NULL,
    "providerAccountId" text NOT NULL,
    "encryptedAppleRefreshToken" text,
    "encryptedNativeAppleRefreshToken" text,
    CONSTRAINT "Account_pkey" PRIMARY KEY (id)
);

CREATE TABLE public."NativeAuthUse" (
    id text NOT NULL,
    expires timestamp(3) without time zone NOT NULL,
    CONSTRAINT "NativeAuthUse_pkey" PRIMARY KEY (id)
);

CREATE TABLE public."Session" (
    id text NOT NULL,
    "sessionToken" text NOT NULL,
    "userId" text NOT NULL,
    expires timestamp(3) without time zone NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    device text DEFAULT '浏览器'::text NOT NULL,
    kind text DEFAULT 'web'::text NOT NULL,
    origin text,
    permissions text[] DEFAULT ARRAY['account_ai'::text] NOT NULL,
    CONSTRAINT "Session_permissions_check" CHECK (((permissions = ARRAY['account_ai'::text]) OR (permissions = ARRAY['account_ai'::text, 'library_sync'::text]))),
    CONSTRAINT "Session_pkey" PRIMARY KEY (id)
);

CREATE TABLE public."AIConnection" (
    "userId" text NOT NULL,
    "baseUrl" text NOT NULL,
    model text NOT NULL,
    "encryptedKey" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "translationPrompt" text DEFAULT ''::text NOT NULL,
    CONSTRAINT "AIConnection_pkey" PRIMARY KEY ("userId")
);

-- Library and reading

CREATE TABLE public."Book" (
    "userId" text NOT NULL,
    id text NOT NULL,
    "sourceHash" text NOT NULL,
    title text NOT NULL,
    content jsonb NOT NULL,
    "shelfState" jsonb DEFAULT '{}'::jsonb NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "mutationId" text NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "deletedAt" timestamp(3) without time zone,
    CONSTRAINT "Book_pkey" PRIMARY KEY ("userId", id)
);

CREATE TABLE public."ReadingProgress" (
    "userId" text NOT NULL,
    "bookId" text NOT NULL,
    "position" jsonb NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "mutationId" text NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "deletedAt" timestamp(3) without time zone,
    CONSTRAINT "ReadingProgress_pkey" PRIMARY KEY ("userId", "bookId")
);

CREATE TABLE public."Note" (
    "userId" text NOT NULL,
    "bookId" text NOT NULL,
    id text NOT NULL,
    "paragraphId" text NOT NULL,
    quote text NOT NULL,
    content text NOT NULL,
    "createdAt" timestamp(3) without time zone NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "mutationId" text NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "deletedAt" timestamp(3) without time zone,
    anchor jsonb,
    CONSTRAINT "Note_pkey" PRIMARY KEY ("userId", "bookId", id)
);

CREATE TABLE public."Bookmark" (
    "userId" text NOT NULL,
    "bookId" text NOT NULL,
    id text NOT NULL,
    body jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "mutationId" text NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "deletedAt" timestamp(3) without time zone,
    CONSTRAINT "Bookmark_pkey" PRIMARY KEY ("userId", "bookId", id)
);

CREATE TABLE public."ChatTurn" (
    "userId" text NOT NULL,
    "bookId" text NOT NULL,
    id text NOT NULL,
    question text NOT NULL,
    answer text NOT NULL,
    sources jsonb NOT NULL,
    partial boolean DEFAULT false NOT NULL,
    "createdAt" timestamp(3) without time zone NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "mutationId" text NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "deletedAt" timestamp(3) without time zone,
    CONSTRAINT "ChatTurn_pkey" PRIMARY KEY ("userId", "bookId", id)
);

-- Translations

CREATE TABLE public."TranslationCache" (
    "userId" text NOT NULL,
    "bookId" text NOT NULL,
    id text NOT NULL,
    "paragraphId" text NOT NULL,
    "targetLanguage" text NOT NULL,
    translation text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "mutationId" text NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "deletedAt" timestamp(3) without time zone,
    CONSTRAINT "TranslationCache_pkey" PRIMARY KEY ("userId", "bookId", id)
);

CREATE TABLE public."TranslationEdition" (
    id text NOT NULL,
    "userId" text NOT NULL,
    "bookId" text NOT NULL,
    "targetLanguage" text NOT NULL,
    "sourceHash" text NOT NULL,
    profile jsonb NOT NULL,
    glossary jsonb DEFAULT '[]'::jsonb NOT NULL,
    state text DEFAULT 'idle'::text NOT NULL,
    error text,
    "leaseToken" text,
    "leaseUntil" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    source jsonb NOT NULL,
    CONSTRAINT "TranslationEdition_pkey" PRIMARY KEY (id)
);

CREATE TABLE public."TranslationChapter" (
    "editionId" text NOT NULL,
    "chapterIndex" integer NOT NULL,
    "sourceHash" text NOT NULL,
    state text DEFAULT 'missing'::text NOT NULL,
    priority integer DEFAULT 0 NOT NULL,
    "totalChunks" integer NOT NULL,
    "completedChunks" integer DEFAULT 0 NOT NULL,
    checkpoint jsonb DEFAULT '[]'::jsonb NOT NULL,
    paragraphs jsonb,
    attempts integer DEFAULT 0 NOT NULL,
    "retryAt" timestamp(3) without time zone,
    error text,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    platform text DEFAULT 'web'::text NOT NULL,
    CONSTRAINT "TranslationChapter_platform_check" CHECK ((platform = ANY (ARRAY['web'::text, 'ios'::text, 'android'::text]))),
    CONSTRAINT "TranslationChapter_pkey" PRIMARY KEY ("editionId", "chapterIndex")
);

CREATE TABLE public."TranslationSelection" (
    "userId" text NOT NULL,
    "bookId" text NOT NULL,
    "targetLanguage" text NOT NULL,
    "editionId" text NOT NULL,
    CONSTRAINT "TranslationSelection_pkey" PRIMARY KEY ("userId", "bookId", "targetLanguage")
);

-- Catalog

CREATE TABLE public."CatalogBook" (
    id text NOT NULL,
    slug text NOT NULL,
    title text NOT NULL,
    author text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    language text DEFAULT 'en'::text NOT NULL,
    category text DEFAULT 'Classics'::text NOT NULL,
    "sourceUrl" text DEFAULT ''::text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "CatalogBook_pkey" PRIMARY KEY (id)
);

CREATE TABLE public."CatalogEdition" (
    id text NOT NULL,
    "bookId" text NOT NULL,
    state text DEFAULT 'queued'::text NOT NULL,
    "chapterCount" integer DEFAULT 0 NOT NULL,
    "paragraphCount" integer DEFAULT 0 NOT NULL,
    "characterCount" integer DEFAULT 0 NOT NULL,
    warnings jsonb DEFAULT '[]'::jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "CatalogEdition_pkey" PRIMARY KEY (id)
);

CREATE TABLE public."CatalogAsset" (
    id text NOT NULL,
    "editionId" text NOT NULL,
    kind text NOT NULL,
    key text NOT NULL,
    mime text NOT NULL,
    "byteLength" integer NOT NULL,
    sha256 text NOT NULL,
    "fileName" text NOT NULL,
    CONSTRAINT "CatalogAsset_pkey" PRIMARY KEY (id)
);

CREATE TABLE public."CatalogImportJob" (
    id text NOT NULL,
    "editionId" text NOT NULL,
    state text DEFAULT 'queued'::text NOT NULL,
    error text,
    attempts integer DEFAULT 0 NOT NULL,
    "leaseToken" text,
    "leaseUntil" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "CatalogImportJob_pkey" PRIMARY KEY (id)
);

CREATE TABLE public."CatalogPublication" (
    "bookId" text NOT NULL,
    "editionId" text NOT NULL,
    "publishedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "CatalogPublication_pkey" PRIMARY KEY ("bookId")
);

CREATE TABLE public."CatalogCollection" (
    id text NOT NULL,
    title text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    "sortOrder" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "CatalogCollection_pkey" PRIMARY KEY (id)
);

CREATE TABLE public."CatalogCollectionItem" (
    "collectionId" text NOT NULL,
    "bookId" text NOT NULL,
    "sortOrder" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "CatalogCollectionItem_pkey" PRIMARY KEY ("collectionId", "bookId")
);

-- AI requests and fiction

CREATE TABLE public."AiModel" (
    id text NOT NULL,
    "baseUrl" text NOT NULL,
    model text NOT NULL,
    parameters jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT "AiModel_pkey" PRIMARY KEY (id)
);

CREATE TABLE public."AiRequest" (
    id text NOT NULL,
    "traceId" text NOT NULL,
    action text NOT NULL,
    subject text,
    platform text NOT NULL,
    provider text NOT NULL,
    model text NOT NULL,
    "durationMs" integer NOT NULL,
    status text NOT NULL,
    usage jsonb,
    "costUsd" double precision,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "AiRequest_pkey" PRIMARY KEY (id)
);

CREATE TABLE public."Story" (
    id text NOT NULL,
    sort integer NOT NULL,
    cover text NOT NULL,
    published boolean DEFAULT false NOT NULL,
    CONSTRAINT "Story_pkey" PRIMARY KEY (id)
);

CREATE TABLE public."StoryRevision" (
    id text NOT NULL,
    "storyId" text NOT NULL,
    language text NOT NULL,
    definition jsonb NOT NULL,
    published boolean DEFAULT false NOT NULL,
    CONSTRAINT "StoryRevision_pkey" PRIMARY KEY (id)
);

CREATE TABLE public."StorySave" (
    id text NOT NULL,
    "userId" text,
    "guestHash" text,
    name text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "revisionId" text NOT NULL,
    source jsonb,
    origin text NOT NULL,
    CONSTRAINT "StorySave_owner_check" CHECK ((num_nonnulls("userId", "guestHash") = 1)),
    CONSTRAINT "StorySave_pkey" PRIMARY KEY (id)
);

CREATE TABLE public."StoryAction" (
    "saveId" text NOT NULL,
    "actionId" text NOT NULL,
    "headId" text NOT NULL,
    action text NOT NULL,
    shortcut boolean NOT NULL,
    state text DEFAULT 'running'::text NOT NULL,
    "runId" text,
    "holdId" text,
    models jsonb NOT NULL,
    platform text NOT NULL,
    traceparent text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "StoryAction_pkey" PRIMARY KEY ("saveId", "actionId")
);

CREATE TABLE public."StoryTurn" (
    "saveId" text NOT NULL,
    number integer NOT NULL,
    id text NOT NULL,
    action text,
    content text NOT NULL,
    choices text[] NOT NULL,
    ending text,
    "actionId" text NOT NULL,
    shortcut boolean DEFAULT false NOT NULL,
    usage jsonb,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "StoryTurn_number_check" CHECK ((number >= 0)),
    CONSTRAINT "StoryTurn_pkey" PRIMARY KEY ("saveId", number),
    CONSTRAINT "StoryTurn_saveId_actionId_key" UNIQUE ("saveId", "actionId"),
    CONSTRAINT "StoryTurn_saveId_id_key" UNIQUE ("saveId", id)
);

CREATE TABLE public."StoryMemory" (
    "turnId" text NOT NULL,
    note jsonb NOT NULL,
    CONSTRAINT "StoryMemory_pkey" PRIMARY KEY ("turnId")
);

CREATE TABLE public."StorySuggestion" (
    "saveId" text NOT NULL,
    "headId" text NOT NULL,
    value jsonb NOT NULL,
    CONSTRAINT "StorySuggestion_pkey" PRIMARY KEY ("saveId")
);

CREATE TABLE public."StoryEmbedding" (
    "turnId" text NOT NULL,
    model text NOT NULL,
    embedding public.vector NOT NULL,
    CONSTRAINT "StoryEmbedding_pkey" PRIMARY KEY ("turnId", model)
);

-- Billing and fulfillment

CREATE TABLE public.billing_bucket (
    wallet text NOT NULL,
    id text NOT NULL,
    kind text NOT NULL,
    amount bigint DEFAULT 0 NOT NULL,
    expires timestamp with time zone,
    CONSTRAINT billing_bucket_amount_check CHECK ((amount >= 0)),
    CONSTRAINT billing_bucket_kind_check CHECK ((kind = ANY (ARRAY['permanent'::text, 'subscription'::text, 'limited'::text, 'reward'::text]))),
    CONSTRAINT billing_bucket_pkey PRIMARY KEY (wallet, id)
);

CREATE TABLE public.billing_claim (
    wallet text NOT NULL,
    task text NOT NULL,
    subject text NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT billing_claim_pkey PRIMARY KEY (wallet, task, subject)
);

CREATE TABLE public.billing_clawback (
    hold_id text NOT NULL,
    platform text NOT NULL,
    txn text NOT NULL,
    amount bigint NOT NULL,
    CONSTRAINT billing_clawback_amount_check CHECK ((amount > 0)),
    CONSTRAINT billing_clawback_pkey PRIMARY KEY (hold_id, platform, txn)
);

CREATE TABLE public.billing_config (
    version integer NOT NULL,
    actor text NOT NULL,
    reason text NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    config jsonb NOT NULL,
    CONSTRAINT billing_config_pkey PRIMARY KEY (version)
);

CREATE TABLE public.billing_delivery_effect (
    payment_id text NOT NULL,
    effect_key text NOT NULL,
    result jsonb NOT NULL,
    completed_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT billing_delivery_effect_pkey PRIMARY KEY (payment_id, effect_key)
);

CREATE TABLE public.billing_event (
    platform text NOT NULL,
    id text NOT NULL,
    wallet text NOT NULL,
    type text NOT NULL,
    at timestamp with time zone NOT NULL,
    CONSTRAINT billing_event_pkey PRIMARY KEY (platform, id)
);

CREATE TABLE public.billing_exposure (
    wallet text NOT NULL,
    version integer NOT NULL,
    wall text NOT NULL,
    variant text NOT NULL,
    kind text NOT NULL,
    sku text NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT billing_exposure_pkey PRIMARY KEY (wallet, version, wall, variant, kind, sku)
);

CREATE TABLE public.billing_guest_limit (
    key text NOT NULL,
    used integer NOT NULL,
    expires timestamp with time zone NOT NULL,
    CONSTRAINT billing_guest_limit_pkey PRIMARY KEY (key)
);

CREATE TABLE public.billing_hold (
    id text NOT NULL,
    wallet text NOT NULL,
    key text NOT NULL,
    action text NOT NULL,
    amount bigint NOT NULL,
    parts jsonb NOT NULL,
    quota text NOT NULL,
    state text NOT NULL,
    quote jsonb NOT NULL,
    usage jsonb,
    charged bigint,
    created timestamp with time zone DEFAULT now() NOT NULL,
    touched timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT billing_hold_state_check CHECK ((state = ANY (ARRAY['open'::text, 'settled'::text, 'released'::text]))),
    CONSTRAINT billing_hold_pkey PRIMARY KEY (id),
    CONSTRAINT billing_hold_wallet_key_key UNIQUE (wallet, key)
);

CREATE TABLE public.billing_identity (
    account_token text NOT NULL,
    wallet text NOT NULL,
    original text NOT NULL,
    created timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT billing_identity_original_key UNIQUE (original),
    CONSTRAINT billing_identity_pkey PRIMARY KEY (account_token)
);

CREATE TABLE public.billing_ledger (
    id bigint NOT NULL,
    wallet text NOT NULL,
    bucket text NOT NULL,
    kind text NOT NULL,
    action text NOT NULL,
    amount bigint NOT NULL,
    ref text NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT billing_ledger_pkey PRIMARY KEY (id)
);

CREATE TABLE public.billing_operation (
    wallet text NOT NULL,
    key text NOT NULL,
    operation text NOT NULL,
    actor text NOT NULL,
    reason text NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT billing_operation_pkey PRIMARY KEY (wallet, key)
);

CREATE TABLE public.billing_order (
    id text NOT NULL,
    type text NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    amount integer NOT NULL,
    currency text NOT NULL,
    quantity integer DEFAULT 1 NOT NULL,
    updated timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    wallet text NOT NULL,
    key text NOT NULL,
    platform text NOT NULL,
    sku text NOT NULL,
    offer jsonb NOT NULL,
    version integer NOT NULL,
    wall text NOT NULL,
    variant text NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    paid boolean DEFAULT false NOT NULL,
    expires timestamp with time zone NOT NULL,
    CONSTRAINT billing_order_amount_check CHECK ((amount >= 0)),
    CONSTRAINT billing_order_quantity_check CHECK ((quantity > 0)),
    CONSTRAINT billing_order_status_check CHECK ((status = ANY (ARRAY['PENDING'::text, 'FULFILLED'::text, 'CANCELLED'::text, 'EXPIRED'::text, 'REFUNDED'::text]))),
    CONSTRAINT billing_order_pkey PRIMARY KEY (id),
    CONSTRAINT billing_order_wallet_key_key UNIQUE (wallet, key)
);

CREATE TABLE public.billing_payment (
    id text NOT NULL,
    order_id text NOT NULL,
    wallet text NOT NULL,
    amount integer NOT NULL,
    currency text NOT NULL,
    gateway text NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    txn text,
    source text,
    recurring boolean NOT NULL,
    extra jsonb DEFAULT '{}'::jsonb NOT NULL,
    expires timestamp with time zone NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    updated timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT billing_payment_amount_check CHECK ((amount >= 0)),
    CONSTRAINT billing_payment_status_check CHECK ((status = ANY (ARRAY['PENDING'::text, 'SUCCEEDED'::text, 'FAILED'::text, 'EXPIRED'::text, 'REFUNDED'::text, 'REQUIRES_ACTION'::text]))),
    CONSTRAINT billing_payment_gateway_txn_key UNIQUE (gateway, txn),
    CONSTRAINT billing_payment_order_id_id_key UNIQUE (order_id, id),
    CONSTRAINT billing_payment_pkey PRIMARY KEY (id)
);

CREATE TABLE public.billing_payment_transaction (
    id text NOT NULL,
    gateway text NOT NULL,
    external_id text NOT NULL,
    kind text NOT NULL,
    amount bigint NOT NULL,
    currency text NOT NULL,
    order_id text NOT NULL,
    payment_id text NOT NULL,
    source text,
    txn text NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    event_id text NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT billing_payment_transaction_gateway_external_id_key UNIQUE (gateway, external_id),
    CONSTRAINT billing_payment_transaction_pkey PRIMARY KEY (id)
);

CREATE TABLE public.billing_purchase (
    platform text NOT NULL,
    txn text NOT NULL,
    wallet text NOT NULL,
    source text,
    sku text NOT NULL,
    at timestamp with time zone NOT NULL,
    amount bigint NOT NULL,
    currency text NOT NULL,
    credited bigint NOT NULL,
    reversed bigint DEFAULT 0 NOT NULL,
    refunded bigint DEFAULT 0 NOT NULL,
    campaign text NOT NULL,
    bonus bigint NOT NULL,
    original_bucket text NOT NULL,
    period_start timestamp with time zone,
    order_id text NOT NULL,
    payment_id text NOT NULL,
    completed_at timestamp with time zone DEFAULT now() NOT NULL,
    refund_at timestamp with time zone,
    plan jsonb,
    ends timestamp with time zone,
    CONSTRAINT billing_purchase_order_id_key UNIQUE (order_id),
    CONSTRAINT billing_purchase_payment_id_key UNIQUE (payment_id),
    CONSTRAINT billing_purchase_pkey PRIMARY KEY (platform, txn)
);

CREATE TABLE public.billing_subscription_cycle (
    id text NOT NULL,
    platform text NOT NULL,
    source text NOT NULL,
    sequence_number integer NOT NULL,
    payment_id text NOT NULL,
    type text NOT NULL,
    status text NOT NULL,
    starts timestamp with time zone NOT NULL,
    expires timestamp with time zone NOT NULL,
    plan jsonb NOT NULL,
    CONSTRAINT billing_subscription_cycle_payment_id_key UNIQUE (payment_id),
    CONSTRAINT billing_subscription_cycle_pkey PRIMARY KEY (id),
    CONSTRAINT billing_subscription_cycle_platform_source_sequence_number_key UNIQUE (platform, source, sequence_number)
);

CREATE TABLE public.billing_subscription_delivery (
    payment_id text NOT NULL,
    cycle_id text NOT NULL,
    plan jsonb NOT NULL,
    created timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    CONSTRAINT billing_subscription_delivery_cycle_id_key UNIQUE (cycle_id),
    CONSTRAINT billing_subscription_delivery_pkey PRIMARY KEY (payment_id)
);

CREATE TABLE public.billing_payment_deliveries (
    platform text NOT NULL,
    event_id text NOT NULL,
    txn text NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT billing_payment_deliveries_pkey PRIMARY KEY (platform, event_id)
);

CREATE TABLE public.billing_payment_receipts (
    platform text NOT NULL,
    txn text NOT NULL,
    holder text NOT NULL,
    source text,
    sku text NOT NULL,
    amount bigint,
    currency text,
    paid_at timestamp with time zone,
    refunded bigint DEFAULT 0 NOT NULL,
    full_refund boolean DEFAULT false NOT NULL,
    refund_at timestamp with time zone,
    refund_event text,
    lifecycle text,
    lifecycle_at timestamp with time zone,
    lifecycle_event text,
    starts timestamp with time zone,
    ends timestamp with time zone,
    CONSTRAINT billing_payment_receipts_amount_check CHECK ((amount >= 0)),
    CONSTRAINT billing_payment_receipts_platform_check CHECK ((platform = ANY (ARRAY['web'::text, 'ios'::text, 'android'::text]))),
    CONSTRAINT billing_payment_receipts_refunded_check CHECK ((refunded >= 0)),
    CONSTRAINT billing_payment_receipts_pkey PRIMARY KEY (platform, txn)
);

CREATE TABLE public.billing_payment_sources (
    platform text NOT NULL,
    source text NOT NULL,
    holder text NOT NULL,
    CONSTRAINT billing_payment_sources_pkey PRIMARY KEY (platform, source)
);

CREATE TABLE public.billing_play_tokens (
    digest text NOT NULL,
    encrypted text NOT NULL,
    holder text NOT NULL,
    live boolean NOT NULL,
    product text NOT NULL,
    source text,
    finalized boolean DEFAULT false NOT NULL,
    expires timestamp with time zone,
    updated timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT billing_play_tokens_pkey PRIMARY KEY (digest)
);

CREATE TABLE public.billing_progress (
    wallet text NOT NULL,
    event text NOT NULL,
    subject text NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT billing_progress_pkey PRIMARY KEY (wallet, event, subject)
);

CREATE TABLE public.billing_reconcile (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    target text NOT NULL,
    kind text NOT NULL,
    platform text NOT NULL,
    order_id text,
    evidence_id text,
    actor text DEFAULT 'worker'::text NOT NULL,
    reason text NOT NULL,
    detail text DEFAULT ''::text NOT NULL,
    state text DEFAULT 'queued'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    dispatch_after timestamp with time zone DEFAULT now() NOT NULL,
    lease_id text,
    lease_until timestamp with time zone,
    resolved_at timestamp with time zone,
    CONSTRAINT billing_reconcile_check CHECK ((((kind = 'channel'::text) AND (order_id IS NULL) AND (evidence_id IS NULL)) OR ((kind <> 'channel'::text) AND ((order_id IS NOT NULL) OR (evidence_id IS NOT NULL))))),
    CONSTRAINT billing_reconcile_kind_check CHECK ((kind = ANY (ARRAY['manual'::text, 'order'::text, 'subscription'::text, 'channel'::text, 'audit'::text]))),
    CONSTRAINT billing_reconcile_platform_check CHECK ((platform = ANY (ARRAY['web'::text, 'ios'::text, 'android'::text]))),
    CONSTRAINT billing_reconcile_state_check CHECK ((state = ANY (ARRAY['queued'::text, 'running'::text, 'verified'::text, 'pending'::text, 'unavailable'::text, 'failed'::text, 'mismatch'::text]))),
    CONSTRAINT billing_reconcile_pkey PRIMARY KEY (id)
);

CREATE TABLE public.billing_reconcile_cursor (
    platform text NOT NULL,
    through_at timestamp with time zone NOT NULL,
    last_success timestamp with time zone,
    CONSTRAINT billing_reconcile_cursor_pkey PRIMARY KEY (platform)
);

CREATE TABLE public.billing_store_evidence (
    id text NOT NULL,
    fingerprint text NOT NULL,
    platform text NOT NULL,
    owner_token text,
    order_id text,
    payment_id text,
    event_id text,
    proof jsonb NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT billing_store_evidence_platform_check CHECK ((platform = ANY (ARRAY['ios'::text, 'android'::text]))),
    CONSTRAINT billing_store_evidence_status_check CHECK ((status = ANY (ARRAY['PENDING'::text, 'RESOLVED'::text, 'REJECTED'::text]))),
    CONSTRAINT billing_store_evidence_fingerprint_key UNIQUE (fingerprint),
    CONSTRAINT billing_store_evidence_pkey PRIMARY KEY (id)
);

CREATE TABLE public.billing_stripe_checkouts (
    id text NOT NULL,
    payment_id text NOT NULL,
    user_id text NOT NULL,
    live boolean NOT NULL,
    checkout_key text NOT NULL,
    customer text NOT NULL,
    sku text NOT NULL,
    price text NOT NULL,
    currency text NOT NULL,
    amount bigint NOT NULL,
    period text NOT NULL,
    session_id text,
    subscription_id text,
    created timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT billing_stripe_checkouts_amount_check CHECK ((amount > 0)),
    CONSTRAINT billing_stripe_checkouts_period_check CHECK ((period = ANY (ARRAY['once'::text, 'month'::text, 'year'::text]))),
    CONSTRAINT billing_stripe_checkouts_pkey PRIMARY KEY (payment_id),
    CONSTRAINT billing_stripe_checkouts_session_id_key UNIQUE (session_id),
    CONSTRAINT billing_stripe_checkouts_subscription_id_key UNIQUE (subscription_id)
);

CREATE TABLE public.billing_stripe_customers (
    user_id text NOT NULL,
    live boolean NOT NULL,
    customer text NOT NULL,
    CONSTRAINT billing_stripe_customers_customer_live_key UNIQUE (customer, live),
    CONSTRAINT billing_stripe_customers_pkey PRIMARY KEY (user_id, live),
    CONSTRAINT billing_stripe_customers_user_id_customer_live_key UNIQUE (user_id, customer, live)
);

CREATE TABLE public.billing_stripe_portals (
    live boolean NOT NULL,
    fingerprint text NOT NULL,
    configuration text NOT NULL,
    CONSTRAINT billing_stripe_portals_pkey PRIMARY KEY (live, fingerprint)
);

CREATE TABLE public.billing_subscription (
    platform text NOT NULL,
    source text NOT NULL,
    wallet text NOT NULL,
    sku text NOT NULL,
    starts timestamp with time zone NOT NULL,
    ends timestamp with time zone NOT NULL,
    renewing boolean NOT NULL,
    updated timestamp with time zone NOT NULL,
    plan jsonb NOT NULL,
    CONSTRAINT billing_subscription_pkey PRIMARY KEY (platform, source)
);

CREATE TABLE public.billing_wallet (
    id text NOT NULL,
    owner text,
    invite text NOT NULL,
    invited_by text,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    created timestamp with time zone DEFAULT now() NOT NULL,
    first_offer timestamp with time zone,
    turns integer DEFAULT 0 NOT NULL,
    qualified boolean DEFAULT false NOT NULL,
    welcomed boolean DEFAULT false NOT NULL,
    CONSTRAINT billing_wallet_invite_key UNIQUE (invite),
    CONSTRAINT billing_wallet_owner_key UNIQUE (owner),
    CONSTRAINT billing_wallet_pkey PRIMARY KEY (id)
);

CREATE TABLE public.billing_webhook_log (
    id text NOT NULL,
    gateway text NOT NULL,
    event_id text NOT NULL,
    kind text NOT NULL,
    gateway_txn text DEFAULT ''::text NOT NULL,
    request_id text NOT NULL,
    status text NOT NULL,
    attempts integer DEFAULT 1 NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    error jsonb,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    processed_at timestamp with time zone,
    CONSTRAINT billing_webhook_log_gateway_check CHECK ((gateway = ANY (ARRAY['STRIPE'::text, 'APPLE'::text, 'GOOGLE'::text]))),
    CONSTRAINT billing_webhook_log_status_check CHECK ((status = ANY (ARRAY['RECEIVED'::text, 'PROCESSING'::text, 'PROCESSED'::text, 'FAILED'::text]))),
    CONSTRAINT billing_webhook_log_gateway_event_id_key UNIQUE (gateway, event_id),
    CONSTRAINT billing_webhook_log_pkey PRIMARY KEY (id)
);

CREATE TABLE public.billing_worker_heartbeat (
    name text NOT NULL,
    instance text NOT NULL,
    heartbeat timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT billing_worker_heartbeat_pkey PRIMARY KEY (name)
);

CREATE SEQUENCE public.billing_ledger_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.billing_ledger_id_seq OWNED BY public.billing_ledger.id;

ALTER TABLE ONLY public.billing_ledger ALTER COLUMN id SET DEFAULT nextval('public.billing_ledger_id_seq'::regclass);

-- Outreach

CREATE TABLE public.outreach_attempt (
    id text NOT NULL,
    delivery_id text NOT NULL,
    channel text NOT NULL,
    provider text NOT NULL,
    installation_id text DEFAULT ''::text NOT NULL,
    recipient_digest text NOT NULL,
    status text DEFAULT 'sending'::text NOT NULL,
    attempts integer DEFAULT 1 NOT NULL,
    provider_id text,
    sent_at timestamp with time zone,
    delivered_at timestamp with time zone,
    receipt_at timestamp with time zone,
    receipt_due_at timestamp with time zone,
    receipt_attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT outreach_attempt_delivery_id_channel_installation_id_key UNIQUE (delivery_id, channel, installation_id),
    CONSTRAINT outreach_attempt_pkey PRIMARY KEY (id)
);

CREATE TABLE public.outreach_config (
    version integer NOT NULL,
    actor text NOT NULL,
    reason text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    config jsonb NOT NULL,
    CONSTRAINT outreach_config_pkey PRIMARY KEY (version)
);

CREATE TABLE public.outreach_delivery (
    id text NOT NULL,
    user_id text NOT NULL,
    campaign_id text NOT NULL,
    version integer NOT NULL,
    variant text NOT NULL,
    category text NOT NULL,
    channels text[] NOT NULL,
    strategy text NOT NULL,
    payload jsonb NOT NULL,
    due_at timestamp with time zone NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    inbox_at timestamp with time zone,
    read_at timestamp with time zone,
    opened_at timestamp with time zone,
    sent_at timestamp with time zone,
    delivered_at timestamp with time zone,
    deleted_at timestamp with time zone,
    bounced_at timestamp with time zone,
    complained_at timestamp with time zone,
    clicked_at timestamp with time zone,
    unsubscribed_at timestamp with time zone,
    dedupe_key text NOT NULL,
    is_test boolean DEFAULT false NOT NULL,
    lease_token text,
    lease_until timestamp with time zone,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    locale text DEFAULT 'en'::text NOT NULL,
    attribution_hours integer DEFAULT 72 NOT NULL,
    opened_channel text,
    priority text DEFAULT 'p0'::text NOT NULL,
    dispatch_after timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT outreach_delivery_opened_channel_check CHECK ((opened_channel = ANY (ARRAY['push'::text, 'inbox'::text, 'email'::text]))),
    CONSTRAINT outreach_delivery_priority_check CHECK ((priority = ANY (ARRAY['p0'::text, 'p1'::text, 'p2'::text]))),
    CONSTRAINT outreach_delivery_strategy_check CHECK ((strategy = ANY (ARRAY['all'::text, 'fallback'::text]))),
    CONSTRAINT outreach_delivery_dedupe_key_key UNIQUE (dedupe_key),
    CONSTRAINT outreach_delivery_pkey PRIMARY KEY (id)
);

CREATE TABLE public.outreach_endpoint (
    installation_id text NOT NULL,
    user_id text NOT NULL,
    session_id text,
    platform text NOT NULL,
    token text,
    native_token text,
    subscription jsonb,
    locale text NOT NULL,
    timezone text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    CONSTRAINT outreach_endpoint_pkey PRIMARY KEY (installation_id)
);

CREATE TABLE public.outreach_event (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    user_id text,
    kind text NOT NULL,
    target_id text DEFAULT ''::text NOT NULL,
    title text DEFAULT ''::text NOT NULL,
    amount bigint DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    processed boolean DEFAULT false NOT NULL,
    CONSTRAINT outreach_event_pkey PRIMARY KEY (id)
);

CREATE TABLE public.outreach_job (
    id text NOT NULL,
    user_id text NOT NULL,
    campaign_id text NOT NULL,
    version integer NOT NULL,
    context jsonb NOT NULL,
    anchor timestamp with time zone NOT NULL,
    due_at timestamp with time zone NOT NULL,
    state text DEFAULT 'pending'::text NOT NULL,
    dispatch_after timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT outreach_job_pkey PRIMARY KEY (id)
);

CREATE TABLE public.outreach_profile (
    user_id text NOT NULL,
    preferences jsonb DEFAULT '{}'::jsonb NOT NULL,
    locale text DEFAULT 'en'::text NOT NULL,
    timezone text DEFAULT 'UTC'::text NOT NULL,
    country text DEFAULT ''::text NOT NULL,
    platform text,
    last_seen timestamp with time zone DEFAULT now() NOT NULL,
    last_read timestamp with time zone,
    last_story timestamp with time zone,
    book_id text,
    story_id text,
    reads integer DEFAULT 0 NOT NULL,
    stories integer DEFAULT 0 NOT NULL,
    unsubscribe_token text DEFAULT ((gen_random_uuid())::text || (gen_random_uuid())::text) NOT NULL,
    CONSTRAINT outreach_profile_pkey PRIMARY KEY (user_id),
    CONSTRAINT outreach_profile_unsubscribe_token_key UNIQUE (unsubscribe_token)
);

CREATE TABLE public.outreach_scan (
    id text NOT NULL,
    version integer NOT NULL,
    campaign_id text,
    cursor_id text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    context jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT outreach_scan_pkey PRIMARY KEY (id)
);

-- Indexes

CREATE UNIQUE INDEX "Account_provider_providerAccountId_key" ON public."Account" USING btree (provider, "providerAccountId");
CREATE INDEX "Account_userId_idx" ON public."Account" USING btree ("userId");
CREATE INDEX "AiRequest_createdAt_idx" ON public."AiRequest" USING btree ("createdAt");
CREATE INDEX "AiRequest_subject_idx" ON public."AiRequest" USING btree (subject);
CREATE INDEX "AiRequest_traceId_idx" ON public."AiRequest" USING btree ("traceId");
CREATE UNIQUE INDEX "Book_userId_sourceHash_key" ON public."Book" USING btree ("userId", "sourceHash");
CREATE UNIQUE INDEX "CatalogAsset_editionId_kind_key" ON public."CatalogAsset" USING btree ("editionId", kind);
CREATE UNIQUE INDEX "CatalogAsset_key_key" ON public."CatalogAsset" USING btree (key);
CREATE UNIQUE INDEX "CatalogBook_slug_key" ON public."CatalogBook" USING btree (slug);
CREATE UNIQUE INDEX "CatalogImportJob_editionId_key" ON public."CatalogImportJob" USING btree ("editionId");
CREATE INDEX "CatalogImportJob_state_leaseUntil_idx" ON public."CatalogImportJob" USING btree (state, "leaseUntil");
CREATE UNIQUE INDEX "CatalogPublication_editionId_key" ON public."CatalogPublication" USING btree ("editionId");
CREATE INDEX "NativeAuthUse_expires_idx" ON public."NativeAuthUse" USING btree (expires);
CREATE INDEX "Session_expires_idx" ON public."Session" USING btree (expires);
CREATE UNIQUE INDEX "Session_sessionToken_key" ON public."Session" USING btree ("sessionToken");
CREATE INDEX "Session_userId_idx" ON public."Session" USING btree ("userId");
CREATE INDEX "StoryAction_holdId_idx" ON public."StoryAction" USING btree ("holdId");
CREATE UNIQUE INDEX "StoryAction_runId_key" ON public."StoryAction" USING btree ("runId");
CREATE UNIQUE INDEX "StoryAction_saveId_key" ON public."StoryAction" USING btree ("saveId") WHERE (state = 'running'::text);
CREATE UNIQUE INDEX "StoryRevision_storyId_language_key" ON public."StoryRevision" USING btree ("storyId", language) WHERE (published = true);
CREATE INDEX "StorySave_guestHash_updatedAt_idx" ON public."StorySave" USING btree ("guestHash", "updatedAt");
CREATE INDEX "StorySave_revisionId_idx" ON public."StorySave" USING btree ("revisionId");
CREATE INDEX "StorySave_userId_updatedAt_idx" ON public."StorySave" USING btree ("userId", "updatedAt");
CREATE INDEX "StoryTurn_id_idx" ON public."StoryTurn" USING btree (id);
CREATE INDEX "TranslationChapter_editionId_state_priority_idx" ON public."TranslationChapter" USING btree ("editionId", state, priority);
CREATE INDEX "TranslationEdition_state_leaseUntil_idx" ON public."TranslationEdition" USING btree (state, "leaseUntil");
CREATE INDEX "TranslationEdition_userId_bookId_targetLanguage_createdAt_idx" ON public."TranslationEdition" USING btree ("userId", "bookId", "targetLanguage", "createdAt");
CREATE UNIQUE INDEX "User_email_key" ON public."User" USING btree (email);
CREATE INDEX billing_clawback_platform_txn_idx ON public.billing_clawback USING btree (platform, txn);
CREATE INDEX billing_guest_limit_expires_idx ON public.billing_guest_limit USING btree (expires);
CREATE INDEX billing_hold_open ON public.billing_hold USING btree (touched) WHERE (state = 'open'::text);
CREATE INDEX billing_hold_wallet_action_quota_idx ON public.billing_hold USING btree (wallet, action, quota);
CREATE INDEX billing_hold_wallet_state_touched_idx ON public.billing_hold USING btree (wallet, state, touched);
CREATE INDEX billing_identity_wallet_idx ON public.billing_identity USING btree (wallet);
CREATE INDEX billing_ledger_wallet_id_idx ON public.billing_ledger USING btree (wallet, id DESC);
CREATE INDEX billing_order_at_id_idx ON public.billing_order USING btree (at DESC, id DESC);
CREATE INDEX billing_order_status_expires_idx ON public.billing_order USING btree (status, expires);
CREATE INDEX billing_order_wallet_at_id_idx ON public.billing_order USING btree (wallet, at DESC, id DESC);
CREATE INDEX billing_order_wallet_platform_sku_at_idx ON public.billing_order USING btree (wallet, platform, sku, at DESC);
CREATE INDEX billing_payment_gateway_source_idx ON public.billing_payment USING btree (gateway, source);
CREATE INDEX billing_payment_receipts_platform_holder_idx ON public.billing_payment_receipts USING btree (platform, holder);
CREATE INDEX billing_payment_status_expires_idx ON public.billing_payment USING btree (status, expires);
CREATE INDEX billing_payment_transaction_gateway_txn_idx ON public.billing_payment_transaction USING btree (gateway, txn);
CREATE INDEX billing_payment_transaction_occurred_at_idx ON public.billing_payment_transaction USING btree (occurred_at);
CREATE INDEX billing_payment_transaction_order_id_idx ON public.billing_payment_transaction USING btree (order_id);
CREATE INDEX billing_payment_transaction_payment_id_idx ON public.billing_payment_transaction USING btree (payment_id);
CREATE INDEX billing_payment_wallet_at_idx ON public.billing_payment USING btree (wallet, at DESC);
CREATE INDEX billing_play_tokens_holder_expires_idx ON public.billing_play_tokens USING btree (holder, expires);
CREATE INDEX billing_progress_wallet_event_at_idx ON public.billing_progress USING btree (wallet, event, at);
CREATE INDEX billing_purchase_wallet_at_idx ON public.billing_purchase USING btree (wallet, at);
CREATE UNIQUE INDEX billing_reconcile_active ON public.billing_reconcile USING btree (target) WHERE (state = ANY (ARRAY['queued'::text, 'running'::text]));
CREATE INDEX billing_reconcile_dispatch_after_idx ON public.billing_reconcile USING btree (dispatch_after) WHERE (state = 'queued'::text);
CREATE INDEX billing_reconcile_lease_until_idx ON public.billing_reconcile USING btree (lease_until) WHERE (state = 'running'::text);
CREATE INDEX billing_reconcile_order_id_created_at_idx ON public.billing_reconcile USING btree (order_id, created_at DESC);
CREATE INDEX billing_reconcile_state_idx ON public.billing_reconcile USING btree (state) WHERE (resolved_at IS NULL);
CREATE INDEX billing_reconcile_target_updated_at_idx ON public.billing_reconcile USING btree (target, updated_at DESC);
CREATE INDEX billing_reconcile_updated_at_idx ON public.billing_reconcile USING btree (updated_at DESC);
CREATE INDEX billing_store_evidence_order_id_status_idx ON public.billing_store_evidence USING btree (order_id, status);
CREATE INDEX billing_store_evidence_owner_token_idx ON public.billing_store_evidence USING btree (owner_token);
CREATE INDEX billing_store_evidence_status_updated_at_idx ON public.billing_store_evidence USING btree (status, updated_at);
CREATE INDEX billing_subscription_cycle_status_expires_idx ON public.billing_subscription_cycle USING btree (status, expires);
CREATE INDEX billing_subscription_wallet_ends_idx ON public.billing_subscription USING btree (wallet, ends);
CREATE INDEX billing_webhook_log_expr_idx ON public.billing_webhook_log USING btree (((payload ->> 'paymentId'::text)));
CREATE INDEX billing_webhook_log_expr_idx1 ON public.billing_webhook_log USING btree (((payload ->> 'orderId'::text)));
CREATE INDEX billing_webhook_log_gateway_gateway_txn_idx ON public.billing_webhook_log USING btree (gateway, gateway_txn);
CREATE INDEX billing_webhook_log_status_updated_at_idx ON public.billing_webhook_log USING btree (status, updated_at DESC);
CREATE INDEX outreach_activity ON public.outreach_event USING btree (user_id, created_at DESC);
CREATE UNIQUE INDEX outreach_attempt_provider_id ON public.outreach_attempt USING btree (provider, provider_id) WHERE (provider_id IS NOT NULL);
CREATE INDEX outreach_attempt_receipts ON public.outreach_attempt USING btree (receipt_due_at) WHERE (receipt_due_at IS NOT NULL);
CREATE INDEX outreach_campaign_user ON public.outreach_delivery USING btree (user_id, campaign_id, created_at DESC);
CREATE INDEX outreach_delivery_campaign ON public.outreach_delivery USING btree (campaign_id, created_at DESC);
CREATE INDEX outreach_delivery_dispatch ON public.outreach_delivery USING btree (dispatch_after, due_at) WHERE (status = 'queued'::text);
CREATE INDEX outreach_delivery_due ON public.outreach_delivery USING btree (due_at, id) WHERE (status = 'queued'::text);
CREATE INDEX outreach_delivery_expiry ON public.outreach_delivery USING btree (lease_until) WHERE (status = 'sending'::text);
CREATE INDEX outreach_delivery_inbox ON public.outreach_delivery USING btree (user_id, inbox_at DESC, id DESC) WHERE ((inbox_at IS NOT NULL) AND (deleted_at IS NULL));
CREATE INDEX outreach_delivery_pending_user ON public.outreach_delivery USING btree (user_id, due_at, id) WHERE (status = 'queued'::text);
CREATE INDEX outreach_delivery_recent ON public.outreach_delivery USING btree (created_at DESC);
CREATE UNIQUE INDEX outreach_delivery_sending ON public.outreach_delivery USING btree (user_id) WHERE (status = 'sending'::text);
CREATE INDEX outreach_delivery_user_sent ON public.outreach_delivery USING btree (user_id, sent_at DESC);
CREATE UNIQUE INDEX outreach_endpoint_expr_idx ON public.outreach_endpoint USING btree (((subscription ->> 'endpoint'::text))) WHERE ((subscription IS NOT NULL) AND enabled);
CREATE UNIQUE INDEX outreach_endpoint_native_token_idx ON public.outreach_endpoint USING btree (native_token) WHERE ((native_token IS NOT NULL) AND enabled);
CREATE UNIQUE INDEX outreach_endpoint_token_idx ON public.outreach_endpoint USING btree (token) WHERE ((token IS NOT NULL) AND enabled);
CREATE INDEX outreach_endpoint_user_id_updated_at_idx ON public.outreach_endpoint USING btree (user_id, updated_at DESC);
CREATE INDEX outreach_event_conversions ON public.outreach_event USING btree (created_at, user_id) WHERE (kind = ANY (ARRAY['read'::text, 'story'::text, 'purchase'::text, 'subscription'::text, 'renewal'::text]));
CREATE INDEX outreach_event_created_at_idx ON public.outreach_event USING btree (created_at) WHERE (NOT processed);
CREATE INDEX outreach_event_user_id_kind_created_at_idx ON public.outreach_event USING btree (user_id, kind, created_at DESC);
CREATE INDEX outreach_job_dispatch ON public.outreach_job USING btree (dispatch_after, due_at) WHERE (state = 'pending'::text);
CREATE INDEX outreach_job_due_at_idx ON public.outreach_job USING btree (due_at) WHERE (state = 'pending'::text);
CREATE INDEX outreach_job_user_id_campaign_id_idx ON public.outreach_job USING btree (user_id, campaign_id);
CREATE INDEX outreach_opened ON public.outreach_delivery USING btree (user_id, opened_at DESC) WHERE ((opened_at IS NOT NULL) AND (NOT is_test));
CREATE INDEX outreach_regular ON public.outreach_delivery USING btree (user_id, created_at DESC) WHERE ((priority = 'p2'::text) AND (NOT is_test));
CREATE INDEX outreach_scan_created_at_idx ON public.outreach_scan USING btree (created_at) WHERE (finished_at IS NULL);

-- Relationships

ALTER TABLE public."AIConnection"
    ADD CONSTRAINT "AIConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."Account"
    ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."Book"
    ADD CONSTRAINT "Book_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."Bookmark"
    ADD CONSTRAINT "Bookmark_userId_bookId_fkey" FOREIGN KEY ("userId", "bookId") REFERENCES public."Book"("userId", id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."CatalogAsset"
    ADD CONSTRAINT "CatalogAsset_editionId_fkey" FOREIGN KEY ("editionId") REFERENCES public."CatalogEdition"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."CatalogCollectionItem"
    ADD CONSTRAINT "CatalogCollectionItem_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES public."CatalogBook"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."CatalogCollectionItem"
    ADD CONSTRAINT "CatalogCollectionItem_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES public."CatalogCollection"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."CatalogEdition"
    ADD CONSTRAINT "CatalogEdition_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES public."CatalogBook"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."CatalogImportJob"
    ADD CONSTRAINT "CatalogImportJob_editionId_fkey" FOREIGN KEY ("editionId") REFERENCES public."CatalogEdition"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."CatalogPublication"
    ADD CONSTRAINT "CatalogPublication_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES public."CatalogBook"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."CatalogPublication"
    ADD CONSTRAINT "CatalogPublication_editionId_fkey" FOREIGN KEY ("editionId") REFERENCES public."CatalogEdition"(id) ON UPDATE CASCADE ON DELETE RESTRICT;
ALTER TABLE public."ChatTurn"
    ADD CONSTRAINT "ChatTurn_userId_bookId_fkey" FOREIGN KEY ("userId", "bookId") REFERENCES public."Book"("userId", id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."Note"
    ADD CONSTRAINT "Note_userId_bookId_fkey" FOREIGN KEY ("userId", "bookId") REFERENCES public."Book"("userId", id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."ReadingProgress"
    ADD CONSTRAINT "ReadingProgress_userId_bookId_fkey" FOREIGN KEY ("userId", "bookId") REFERENCES public."Book"("userId", id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."Session"
    ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."StoryAction"
    ADD CONSTRAINT "StoryAction_saveId_fkey" FOREIGN KEY ("saveId") REFERENCES public."StorySave"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."StoryRevision"
    ADD CONSTRAINT "StoryRevision_storyId_fkey" FOREIGN KEY ("storyId") REFERENCES public."Story"(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE public."StorySave"
    ADD CONSTRAINT "StorySave_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES public."StoryRevision"(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE public."StorySave"
    ADD CONSTRAINT "StorySave_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."StorySuggestion"
    ADD CONSTRAINT "StorySuggestion_saveId_fkey" FOREIGN KEY ("saveId") REFERENCES public."StorySave"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."StoryTurn"
    ADD CONSTRAINT "StoryTurn_saveId_fkey" FOREIGN KEY ("saveId") REFERENCES public."StorySave"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."TranslationCache"
    ADD CONSTRAINT "TranslationCache_userId_bookId_fkey" FOREIGN KEY ("userId", "bookId") REFERENCES public."Book"("userId", id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."TranslationChapter"
    ADD CONSTRAINT "TranslationChapter_editionId_fkey" FOREIGN KEY ("editionId") REFERENCES public."TranslationEdition"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."TranslationEdition"
    ADD CONSTRAINT "TranslationEdition_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."TranslationSelection"
    ADD CONSTRAINT "TranslationSelection_editionId_fkey" FOREIGN KEY ("editionId") REFERENCES public."TranslationEdition"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public."TranslationSelection"
    ADD CONSTRAINT "TranslationSelection_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public.billing_bucket
    ADD CONSTRAINT billing_bucket_wallet_fkey FOREIGN KEY (wallet) REFERENCES public.billing_wallet(id) ON DELETE CASCADE;
ALTER TABLE public.billing_claim
    ADD CONSTRAINT billing_claim_wallet_fkey FOREIGN KEY (wallet) REFERENCES public.billing_wallet(id) ON DELETE CASCADE;
ALTER TABLE public.billing_clawback
    ADD CONSTRAINT billing_clawback_hold_id_fkey FOREIGN KEY (hold_id) REFERENCES public.billing_hold(id) ON DELETE CASCADE;
ALTER TABLE public.billing_clawback
    ADD CONSTRAINT billing_clawback_platform_txn_fkey FOREIGN KEY (platform, txn) REFERENCES public.billing_purchase(platform, txn) ON DELETE CASCADE;
ALTER TABLE public.billing_delivery_effect
    ADD CONSTRAINT billing_delivery_effect_payment_id_fkey FOREIGN KEY (payment_id) REFERENCES public.billing_purchase(payment_id) ON DELETE CASCADE;
ALTER TABLE public.billing_event
    ADD CONSTRAINT billing_event_wallet_fkey FOREIGN KEY (wallet) REFERENCES public.billing_wallet(id) ON DELETE CASCADE;
ALTER TABLE public.billing_exposure
    ADD CONSTRAINT billing_exposure_wallet_fkey FOREIGN KEY (wallet) REFERENCES public.billing_wallet(id) ON DELETE CASCADE;
ALTER TABLE public.billing_hold
    ADD CONSTRAINT billing_hold_wallet_fkey FOREIGN KEY (wallet) REFERENCES public.billing_wallet(id) ON DELETE CASCADE;
ALTER TABLE public.billing_identity
    ADD CONSTRAINT billing_identity_wallet_fkey FOREIGN KEY (wallet) REFERENCES public.billing_wallet(id) ON DELETE CASCADE;
ALTER TABLE public.billing_ledger
    ADD CONSTRAINT billing_ledger_wallet_fkey FOREIGN KEY (wallet) REFERENCES public.billing_wallet(id) ON DELETE CASCADE;
ALTER TABLE public.billing_operation
    ADD CONSTRAINT billing_operation_wallet_fkey FOREIGN KEY (wallet) REFERENCES public.billing_wallet(id) ON DELETE CASCADE;
ALTER TABLE public.billing_order
    ADD CONSTRAINT billing_order_wallet_fkey FOREIGN KEY (wallet) REFERENCES public.billing_wallet(id) ON DELETE CASCADE;
ALTER TABLE public.billing_payment_deliveries
    ADD CONSTRAINT billing_payment_deliveries_platform_txn_fkey FOREIGN KEY (platform, txn) REFERENCES public.billing_payment_receipts(platform, txn);
ALTER TABLE public.billing_payment
    ADD CONSTRAINT billing_payment_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.billing_order(id) ON DELETE CASCADE;
ALTER TABLE public.billing_payment_receipts
    ADD CONSTRAINT billing_payment_receipts_platform_source_fkey FOREIGN KEY (platform, source) REFERENCES public.billing_payment_sources(platform, source);
ALTER TABLE public.billing_payment
    ADD CONSTRAINT billing_payment_wallet_fkey FOREIGN KEY (wallet) REFERENCES public.billing_wallet(id) ON DELETE CASCADE;
ALTER TABLE public.billing_play_tokens
    ADD CONSTRAINT billing_play_tokens_holder_fkey FOREIGN KEY (holder) REFERENCES public.billing_identity(account_token) ON DELETE CASCADE;
ALTER TABLE public.billing_progress
    ADD CONSTRAINT billing_progress_wallet_fkey FOREIGN KEY (wallet) REFERENCES public.billing_wallet(id) ON DELETE CASCADE;
ALTER TABLE public.billing_purchase
    ADD CONSTRAINT billing_purchase_order_id_payment_id_fkey FOREIGN KEY (order_id, payment_id) REFERENCES public.billing_payment(order_id, id) ON DELETE CASCADE;
ALTER TABLE public.billing_purchase
    ADD CONSTRAINT billing_purchase_wallet_fkey FOREIGN KEY (wallet) REFERENCES public.billing_wallet(id) ON DELETE CASCADE;
ALTER TABLE public.billing_reconcile
    ADD CONSTRAINT billing_reconcile_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.billing_order(id) ON DELETE CASCADE;
ALTER TABLE public.billing_store_evidence
    ADD CONSTRAINT billing_store_evidence_order_id_payment_id_fkey FOREIGN KEY (order_id, payment_id) REFERENCES public.billing_payment(order_id, id) ON DELETE CASCADE;
ALTER TABLE public.billing_store_evidence
    ADD CONSTRAINT billing_store_evidence_owner_token_fkey FOREIGN KEY (owner_token) REFERENCES public.billing_identity(account_token) ON DELETE CASCADE;
ALTER TABLE public.billing_stripe_checkouts
    ADD CONSTRAINT billing_stripe_checkouts_id_payment_id_fkey FOREIGN KEY (id, payment_id) REFERENCES public.billing_payment(order_id, id) ON DELETE CASCADE;
ALTER TABLE public.billing_stripe_checkouts
    ADD CONSTRAINT billing_stripe_checkouts_user_id_customer_live_fkey FOREIGN KEY (user_id, customer, live) REFERENCES public.billing_stripe_customers(user_id, customer, live) ON DELETE CASCADE;
ALTER TABLE public.billing_stripe_checkouts
    ADD CONSTRAINT billing_stripe_checkouts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.billing_wallet(id) ON DELETE CASCADE;
ALTER TABLE public.billing_stripe_customers
    ADD CONSTRAINT billing_stripe_customers_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.billing_wallet(id) ON DELETE CASCADE;
ALTER TABLE public.billing_subscription_cycle
    ADD CONSTRAINT billing_subscription_cycle_payment_id_fkey FOREIGN KEY (payment_id) REFERENCES public.billing_payment(id) ON DELETE CASCADE;
ALTER TABLE public.billing_subscription_delivery
    ADD CONSTRAINT billing_subscription_delivery_cycle_id_fkey FOREIGN KEY (cycle_id) REFERENCES public.billing_subscription_cycle(id) ON DELETE CASCADE;
ALTER TABLE public.billing_subscription_delivery
    ADD CONSTRAINT billing_subscription_delivery_payment_id_fkey FOREIGN KEY (payment_id) REFERENCES public.billing_purchase(payment_id) ON DELETE CASCADE;
ALTER TABLE public.billing_subscription
    ADD CONSTRAINT billing_subscription_wallet_fkey FOREIGN KEY (wallet) REFERENCES public.billing_wallet(id) ON DELETE CASCADE;
ALTER TABLE public.billing_wallet
    ADD CONSTRAINT billing_wallet_invited_by_fkey FOREIGN KEY (invited_by) REFERENCES public.billing_wallet(id) ON DELETE SET NULL;
ALTER TABLE public.billing_wallet
    ADD CONSTRAINT billing_wallet_owner_fkey FOREIGN KEY (owner) REFERENCES public."User"(id) ON DELETE CASCADE;
ALTER TABLE public.outreach_attempt
    ADD CONSTRAINT outreach_attempt_delivery_id_fkey FOREIGN KEY (delivery_id) REFERENCES public.outreach_delivery(id) ON DELETE CASCADE;
ALTER TABLE public.outreach_delivery
    ADD CONSTRAINT outreach_delivery_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."User"(id) ON DELETE CASCADE;
ALTER TABLE public.outreach_endpoint
    ADD CONSTRAINT outreach_endpoint_session_id_fkey FOREIGN KEY (session_id) REFERENCES public."Session"(id) ON DELETE CASCADE;
ALTER TABLE public.outreach_endpoint
    ADD CONSTRAINT outreach_endpoint_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."User"(id) ON DELETE CASCADE;
ALTER TABLE public.outreach_event
    ADD CONSTRAINT outreach_event_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."User"(id) ON DELETE CASCADE;
ALTER TABLE public.outreach_job
    ADD CONSTRAINT outreach_job_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."User"(id) ON DELETE CASCADE;
ALTER TABLE public.outreach_profile
    ADD CONSTRAINT outreach_profile_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."User"(id) ON DELETE CASCADE;

-- Order reconciliation

CREATE VIEW public.billing_order_discrepancy AS
 SELECT o.id AS order_id,
    o.platform,
        CASE
            WHEN ((o.paid IS DISTINCT FROM (d.payment_id IS NOT NULL)) OR ((o.status = ANY (ARRAY['FULFILLED'::text, 'REFUNDED'::text])) IS DISTINCT FROM o.paid)) THEN 'order_delivery'::text
            WHEN (EXISTS ( SELECT 1
               FROM public.billing_payment p
              WHERE ((p.order_id = o.id) AND (p.status = ANY (ARRAY['SUCCEEDED'::text, 'REFUNDED'::text])) AND ((d.payment_id IS DISTINCT FROM p.id) OR (d.txn IS DISTINCT FROM p.txn) OR (p.wallet <> o.wallet))))) THEN 'payment_delivery'::text
            WHEN ((d.payment_id IS NOT NULL) AND (NOT (EXISTS ( SELECT 1
               FROM public.billing_payment p
              WHERE ((p.id = d.payment_id) AND (p.status =
                    CASE
                        WHEN (o.status = 'REFUNDED'::text) THEN 'REFUNDED'::text
                        ELSE 'SUCCEEDED'::text
                    END)))))) THEN 'payment_status'::text
            WHEN ((d.payment_id IS NOT NULL) AND (NOT (EXISTS ( SELECT 1
               FROM public.billing_delivery_effect ef
              WHERE ((ef.payment_id = d.payment_id) AND (ef.effect_key = 'credits'::text) AND (((ef.result ->> 'credits'::text))::bigint = d.credited)))))) THEN 'credit_receipt'::text
            WHEN ((d.payment_id IS NOT NULL) AND ((o.offer ->> 'kind'::text) = 'subscription'::text) AND (NOT (EXISTS ( SELECT 1
               FROM ((public.billing_subscription_delivery s
                 JOIN public.billing_subscription_cycle c ON ((c.id = s.cycle_id)))
                 JOIN public.billing_delivery_effect ef ON (((ef.payment_id = s.payment_id) AND (ef.effect_key = 'membership'::text))))
              WHERE ((s.payment_id = d.payment_id) AND (s.completed_at IS NOT NULL) AND (c.payment_id = s.payment_id)))))) THEN 'subscription_delivery'::text
            WHEN (EXISTS ( SELECT 1
               FROM public.billing_payment_transaction t
              WHERE ((t.order_id = o.id) AND ((t.payment_id IS DISTINCT FROM d.payment_id) OR (t.currency IS DISTINCT FROM d.currency) OR (t.txn IS DISTINCT FROM d.txn))))) THEN 'cash_identity'::text
            WHEN ((d.payment_id IS NOT NULL) AND (NOT (EXISTS ( SELECT 1
               FROM public.billing_payment_transaction t
              WHERE (t.payment_id = d.payment_id)
              GROUP BY t.payment_id
             HAVING ((sum(t.amount) = ((d.amount - d.refunded))::numeric) AND (sum(t.amount) FILTER (WHERE (t.kind = ANY (ARRAY['ONE_OFF_CHARGE'::text, 'SUBSCRIPTION_INITIAL_CHARGE'::text, 'SUBSCRIPTION_RENEWAL_CHARGE'::text]))) = (d.amount)::numeric) AND (count(*) FILTER (WHERE (t.kind = ANY (ARRAY['ONE_OFF_CHARGE'::text, 'SUBSCRIPTION_INITIAL_CHARGE'::text, 'SUBSCRIPTION_RENEWAL_CHARGE'::text]))) = 1)))))) THEN 'cash_total'::text
            ELSE NULL::text
        END AS issue
   FROM (public.billing_order o
     LEFT JOIN public.billing_purchase d ON ((d.order_id = o.id)))
  WHERE (o.deleted_at IS NULL);

-- Initial models and story editions. Seed the catalog before installing publication triggers.

INSERT INTO public.billing_config (version, actor, reason, config) VALUES
  (0, 'system', '初始配置', $config${"enabled":false,"platforms":{"ios":false,"android":false,"web":false},"mobileAI":{"ios":{"model":"default","free":false},"android":{"model":"default","free":false}},"deepseek":{"model":"deepseek-ai/deepseek-v4.1-flash-1017-maas","contextWindow":1048576,"maxTokens":1048576,"reasoningEffort":"none"},"currency":"USD","firstPurchaseSeconds":600,"firstPurchaseActions":["fiction.turn"],"welcome":0,"guestWelcome":0,"guestDaily":0,"guestPerMinute":0,"guestDailyPerIp":0,"inviteDays":7,"inviteTurns":1,"inviteHours":24,"rewardImageCap":0,"rewardMonthlyCap":0,"rewardExpiryDays":0,"sandbox":false,"sandboxAccounts":[],"products":[],"actions":[{"id":"fiction.start","name":{"zh-CN":"新建小说或续写存档","en":"Start a story or continuation"},"enabled":true,"memberOnly":false,"guest":true,"unit":"request","price":0,"per":1,"freeCount":0},{"id":"fiction.turn","name":{"zh-CN":"推进剧情或续写","en":"Story turn or continuation"},"enabled":true,"memberOnly":false,"guest":false,"unit":"request","price":0,"per":1,"freeCount":0},{"id":"reading.assistant","name":{"zh-CN":"阅读问答","en":"Reading assistant"},"enabled":true,"memberOnly":false,"guest":false,"unit":"request","price":0,"per":1,"freeCount":0},{"id":"reading.explain","name":{"zh-CN":"选文解释","en":"Explain a passage"},"enabled":true,"memberOnly":false,"guest":false,"unit":"request","price":0,"per":1,"freeCount":0},{"id":"reading.terms","name":{"zh-CN":"检索关键词","en":"Search terms"},"enabled":true,"memberOnly":false,"guest":false,"unit":"request","price":0,"per":1,"freeCount":0},{"id":"reading.translate","name":{"zh-CN":"翻译批次","en":"Translate a batch"},"enabled":true,"memberOnly":false,"guest":false,"unit":"character","price":0,"per":1000,"freeCount":0},{"id":"fiction.create","name":{"zh-CN":"生成故事","en":"Create story"},"enabled":true,"memberOnly":false,"guest":false,"unit":"request","price":0,"per":1,"freeCount":0},{"id":"fiction.image","name":{"zh-CN":"生成插图","en":"Generate image"},"enabled":true,"memberOnly":false,"guest":false,"unit":"image","price":0,"per":1,"freeCount":0},{"id":"studio.image","name":{"zh-CN":"工作台出图","en":"Studio image"},"enabled":true,"memberOnly":false,"guest":false,"unit":"image","price":0,"per":1,"freeCount":0},{"id":"studio.image.hd","name":{"zh-CN":"高清出图","en":"HD image"},"enabled":true,"memberOnly":false,"guest":false,"unit":"image","price":0,"per":1,"freeCount":0},{"id":"studio.revise","name":{"zh-CN":"局部改写","en":"Revise"},"enabled":true,"memberOnly":false,"guest":false,"unit":"request","price":0,"per":1,"freeCount":0},{"id":"studio.revise.full","name":{"zh-CN":"全文改写","en":"Full rewrite"},"enabled":true,"memberOnly":false,"guest":false,"unit":"request","price":0,"per":1,"freeCount":0},{"id":"studio.video","name":{"zh-CN":"视频","en":"Video"},"enabled":true,"memberOnly":false,"guest":false,"unit":"second","price":0,"per":1,"freeCount":0},{"id":"studio.video.hd","name":{"zh-CN":"高清视频","en":"HD video"},"enabled":true,"memberOnly":false,"guest":false,"unit":"second","price":0,"per":1,"freeCount":0},{"id":"studio.audio","name":{"zh-CN":"音效","en":"Sound effect"},"enabled":true,"memberOnly":false,"guest":false,"unit":"request","price":0,"per":1,"freeCount":0},{"id":"studio.music","name":{"zh-CN":"完整音频","en":"Music"},"enabled":true,"memberOnly":false,"guest":false,"unit":"request","price":0,"per":1,"freeCount":0},{"id":"studio.portrait","name":{"zh-CN":"动态立绘","en":"Portrait"},"enabled":true,"memberOnly":false,"guest":false,"unit":"request","price":0,"per":1,"freeCount":0},{"id":"studio.expression","name":{"zh-CN":"立绘表情","en":"Expression"},"enabled":true,"memberOnly":false,"guest":false,"unit":"request","price":0,"per":1,"freeCount":0}],"models":[],"tasks":[],"campaigns":[],"walls":[{"id":"main","enabled":true,"audience":{"platforms":[],"countries":[],"tags":[],"minBuild":0,"maxBuild":0,"customer":"all","newDays":7},"triggers":["store","manual","insufficient","membership"],"actions":[],"threshold":0,"startsAt":"","endsAt":"","variants":[{"id":"default","weight":100,"title":{"zh-CN":"积分与会员","en":"Credits & membership"},"subtitle":{"zh-CN":"","en":""},"cta":{"zh-CN":"继续","en":"Continue"},"layout":"cards","skus":[],"preferred":"","recommended":"","maxItems":0}]}]}$config$::jsonb);

INSERT INTO public."AiModel" (id, "baseUrl", model, parameters) VALUES
    ('fiction-embedding', 'https://openrouter.ai/api/v1', 'baai/bge-m3', '{"cost": {"input": 0.01, "output": 0}, "contextWindow": 8194}');

INSERT INTO public."Story" (id, sort, cover, published) VALUES
    ('rain', 1, '/fiction/rain.jpg', true),
    ('tide', 2, '/fiction/tide.jpg', true),
    ('orbit', 3, '/fiction/orbit.jpg', true),
    ('reader-continuation', 0, '', false);

INSERT INTO public."StoryRevision" (id, "storyId", language, definition, published) VALUES
    ('e2c078c6-0bbf-411e-be10-44e091a5ba3d', 'orbit', 'en', $story${
  "blurb": "On evacuation day a dead antenna picks up a distress call in my own voice.",
  "genre": "Science fiction",
  "title": "The Seventh Sunset",
  "choices": [
    "Ask Mo to hold above the valley",
    "Reconnect the antenna",
    "Search the ridge along the dish’s bearing"
  ],
  "opening": "I backed out the last screw and the whole valley fell silent.\n\n“Ground station offline,” I reported to orbit.\n\nMo whistled. “Clock out, Yao. Look up.”\n\nThe shuttle cut across the rings, trailing a pale pink thread. Behind me, the dish I’d just disconnected swung slowly around to face me.\n\nSomeone was panting in my helmet.\n\n“Mo, don’t land. Do you copy? Don’t come for me.”\n\nIt was my voice.",
  "premise": "We are evacuating an observatory on a moon of a ringed planet. Every seventh sunset a gravitational echo bends radio signals back from the future along the valley. The shuttle has fuel for one trip.",
  "direction": "Root the solitude in tangible repairs. The voice is warning of a landslide. Let the reader determine when and why the signal was sent, decide whether to trust Mo and change the evacuation route. Pay off promises in the ending.",
  "characters": "I am Yao, a maintenance engineer. Mo, the pilot in orbit, once broke regulations to turn back for me in training. The station computer reports telemetry literally."
}$story$, true),
    ('4c915946-bb29-403a-8fd7-8856db323206', 'orbit', 'zh', $story${
  "blurb": "撤离前夕，无人值守的天线收到了我的求救信号。",
  "genre": "科幻",
  "title": "第七次日落",
  "choices": [
    "让秦墨先在上空盘旋",
    "把天线重新接上电源",
    "沿着天线指向的山脊搜寻"
  ],
  "opening": "我拧下最后一颗螺丝，整座山谷安静下来。\n\n“地面站已关闭。”我向轨道报告。\n\n秦墨吹了声口哨。“下班了，季工。抬头。”\n\n救生艇划过行星光环，在天幕上留下一道粉白的线。就在这时，身后那面断了电的天线缓缓转向了我。\n\n头盔里传来一阵急促的喘息。\n\n“秦墨，别降落。听见没有？别来接我。”\n\n是我的声音。",
  "premise": "环星的荒原观测站即将撤离。地表每隔七次日落发生一次引力回声，电波会沿山谷从未来折返。救生艇的燃料只够往返一次。",
  "direction": "写出真实的修理细节和辽阔的孤独感。电波中的我正在警告一场山体滑坡。让读者判断信号的时间和意图，决定是否相信同伴、改变撤离路线。结局要兑现他们做过的承诺。",
  "characters": "我是维修工程师季遥。领航员秦墨在轨道上等我，曾在训练时为我违规返航。站内电脑只会忠实转述遥测数据。"
}$story$, true),
    ('a95b6554-104b-4a69-a72b-dbd01c8f2d2b', 'rain', 'en', $story${
  "blurb": "My sister vanished five years ago. Tonight she called from the booth across the street.",
  "genre": "Mystery",
  "title": "The Call in the Rain",
  "choices": [
    "Pull the curtain aside and wave",
    "Ask her quietly what day it is",
    "Watch the reflection in the glass as I back away"
  ],
  "opening": "I was lowering the old landline into a moving box when it rang.\n\nThe movers had unplugged it. The clear plastic jack lay at my feet.\n\n“Leave the lights off.”\n\nMy fingers closed around the receiver. Five years since I’d heard my sister’s voice. I thought I’d forgotten it, until she swallowed the last syllable.\n\n“I’m downstairs. Look out the window.”\n\nAcross the street, a light burned in the phone booth the city had meant to tear down. A woman in a yellow raincoat stood with her back to me, a red receiver pressed to her ear.\n\nShe turned.\n\n“Who’s that at your window?”",
  "premise": "A rainstorm on the old riverfront. Ten years ago we jammed a coin with a hole in its center into the payphone. My sister disappeared during a flood five years ago. Tonight she calls my disconnected landline.",
  "direction": "Build a mystery out of ordinary sounds. The phone booth is five years in the past. The line connects only while both rainstorms overlap. Let the reader discover the gap through water levels, power failures and witnesses. Who can be saved, and will Qing make the same choice this time? Follow consequences toward multiple possible endings.",
  "characters": "I restore audio recordings and live on the third floor at 7 Springtide Lane. My older sister Qing swallows the last syllable of a sentence and taps twice with a fingernail when nervous. Mr Zheng, the retired electrician next door, knows who took the floodgate key that night."
}$story$, true),
    ('6efb993c-ec0e-4853-98f7-8e7474fa2082', 'rain', 'zh', $story${
  "blurb": "五年前失踪的姐姐打来电话。她说，她就在我家楼下。",
  "genre": "悬疑",
  "title": "雨夜来电",
  "choices": [
    "拉开窗帘，朝她挥手",
    "轻声问她，今天是哪一天",
    "盯着玻璃上的倒影，慢慢往后退"
  ],
  "opening": "我正要把客厅那部旧座机装进纸箱，电话响了。\n\n搬家师傅已经把线拔了。那截透明的水晶头就躺在我脚边。\n\n“别开灯。”\n\n我握紧听筒。五年没听见姐姐的声音了，我以为自己早就忘了，直到她轻轻咽掉最后那个字。\n\n“我在楼下。你往窗外看。”\n\n马路对面，那座早该拆掉的电话亭亮着灯。一个穿黄雨衣的女人背对我，手里握着红色的听筒。\n\n她忽然回过头。\n\n“你家窗边站的是谁？”",
  "premise": "临江老街的暴雨夜。十年前我们给电话亭的投币口塞过一枚从中间钻了孔的五角硬币。五年前姐姐在旧城水灾中失踪，今晚她借停用的电话亭接通我家的座机。",
  "direction": "从日常声响中展开悬疑。电话亭与楼上相差五年，通话只有在两场暴雨同时落下时才能接通。让读者通过水位、停电和邻居的证词逐渐发现时间差。关键抉择是如何救下被困的人以及是否改变姐姐的选择。每种行动都应有后果，允许多种合理结局。",
  "characters": "我，住在春潮巷七号三楼的录音修复师。姐姐林青习惯把一句话的末尾说得很轻，紧张时会用指甲敲两下。老邻居郑伯是当年值夜班的电工，知道那晚谁把防洪闸的钥匙带走了。"
}$story$, true),
    ('reader-continuation-en', 'reader-continuation', 'en', $story${}$story$, false),
    ('reader-continuation-zh', 'reader-continuation', 'zh', $story${}$story$, false),
    ('c1105478-d615-45b7-855d-e9f4b5862161', 'tide', 'en', $story${
  "blurb": "The island surfaces for an hour a day. My last letter is addressed to tomorrow’s me.",
  "genre": "Fantasy",
  "title": "The Low Tide Post",
  "choices": [
    "Ask if his name is Cheng",
    "Hold the letter up to the lighthouse beam",
    "Tie up the boat and help fix the roof"
  ],
  "opening": "When the lighthouse came up out of the sea, my keel scraped the post office roof.\n\nTiles went clattering into the water. A dripping young man poked his head out of the chimney, holding two cups of tea.\n\n“Just met you and you already owe me a roof.” He handed me the cup without sugar.\n\nOne envelope remained in the mailbag. I recognized my handwriting.\n\nTo me, tomorrow.\n\nA note on the back was still wet.\n\nWhatever you do, don’t let Cheng remember me.",
  "premise": "An island rises from the sea at low tide. Its post office sends letters across time. Postage costs a memory shared by sender and addressee.",
  "direction": "Keep the humor gentle and the tide urgent. Reveal the cost of postage through details. The captain can withhold a letter or invent a way of remembering. Discover why these two keep meeting for the first time.",
  "characters": "I have just taken over the mail boat. I know every lighthouse signal. Cheng, the island’s only postman, brings me unsweetened tea each time he claims we have just met."
}$story$, true),
    ('70d5d0ce-2402-418a-926f-9f41fb03a96c', 'tide', 'zh', $story${
  "blurb": "小岛每天只出现一小时。今天，最后一封信寄给明天的我。",
  "genre": "奇幻",
  "title": "退潮邮局",
  "choices": [
    "问他是不是叫阿澄",
    "把信举到灯塔的光里",
    "先系好缆绳，上屋顶帮忙"
  ],
  "opening": "灯塔从水里冒出来的时候，我的船底蹭到了邮局的屋顶。\n\n瓦片哗啦啦掉了一片。一个湿漉漉的年轻人从烟囱里探出头来，手里端着两杯茶。\n\n“头一回见面，就得请你赔个屋顶。”他把没放糖的那杯递给我。\n\n邮袋里只剩最后一封信。信封上是我的笔迹。\n\n收件人：明天的我。\n\n背面还有一行小字，墨水没干。\n\n千万别让阿澄记起我。",
  "premise": "一座退潮时升出海面的小岛，一间可以把信寄往别的日子的邮局。每次寄信都会用掉寄件人和收件人共有的一段记忆。",
  "direction": "以温柔幽默和潮水的紧迫感推进。让寄信的代价通过细节浮现，船长有权拒绝寄信或另找办法保留记忆。核心牵挂是两人一次次重新相识的原因。",
  "characters": "我是刚接手邮船的船长，记得每座灯塔的灯号。阿澄是岛上唯一的邮差，他总在自称第一次见我时给我带一杯不加糖的红茶。"
}$story$, true);

-- Story revision integrity and event capture

CREATE FUNCTION public.outreach_business_event() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
 account_id text; event_kind text; object_id text := ''; label text := ''; quantity bigint := 0;
BEGIN
 IF TG_TABLE_NAME='User' THEN
   account_id:=NEW.id;
   INSERT INTO outreach_profile(user_id) VALUES(account_id) ON CONFLICT DO NOTHING;
   event_kind:='register';
 ELSIF TG_TABLE_NAME='TranslationEdition' THEN
   account_id:=NEW."userId"; object_id:=NEW."bookId";
   SELECT title INTO label FROM "Book" WHERE "userId"=account_id AND id=object_id;
   event_kind:=CASE WHEN NEW.state='ready' THEN 'translation_done' ELSE 'translation_failed' END;
 ELSIF TG_TABLE_NAME='StoryRevision' THEN
   IF NEW.published THEN
     INSERT INTO outreach_event(kind,target_id,title) VALUES ('chapter', NEW."storyId", coalesce(NEW.definition->>'title',''));
   END IF;
   RETURN NEW;
 ELSE
   SELECT owner INTO account_id FROM billing_wallet WHERE id=NEW.wallet;
   IF account_id IS NULL THEN RETURN NEW; END IF;
   CASE TG_TABLE_NAME
    WHEN 'billing_purchase' THEN
      IF NEW.txn LIKE 'sandbox:%' THEN RETURN NEW; END IF;
      IF TG_OP='UPDATE' THEN event_kind:='refund';
      ELSIF NEW.period_start IS NULL THEN event_kind:='purchase';
      ELSIF EXISTS(SELECT 1 FROM billing_order WHERE id=NEW.order_id AND type='RENEWAL') THEN event_kind:='renewal';
      ELSE event_kind:='subscription'; END IF;
      quantity:=NEW.credited;
    WHEN 'billing_subscription' THEN
      IF NEW.source LIKE 'sandbox:%' THEN RETURN NEW; END IF;
      event_kind:=CASE WHEN NEW.ends<=now() THEN 'expired' WHEN NEW.renewing THEN 'resume' ELSE 'cancel' END;
    WHEN 'billing_payment' THEN
      IF coalesce(NEW.txn,NEW.source,'') LIKE 'sandbox:%' THEN RETURN NEW; END IF;
      event_kind:='payment_failed';
    WHEN 'billing_exposure' THEN event_kind:='paywall';
    WHEN 'billing_order' THEN event_kind:='checkout';
    WHEN 'billing_ledger' THEN event_kind:='reward'; quantity:=NEW.amount;
    WHEN 'billing_hold' THEN event_kind:='spent'; quantity:=NEW.charged;
   END CASE;
 END IF;
 INSERT INTO outreach_event(user_id,kind,target_id,title,amount)
 VALUES(account_id,event_kind,object_id,coalesce(label,''),quantity);
 RETURN NEW;
END $$;

CREATE FUNCTION public."rejectStoryRevisionEdit"() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    RAISE EXCEPTION 'StoryRevision % is immutable. Publish a new revision instead.', OLD."id";
END;
$$;

CREATE TRIGGER "StoryRevision_immutable" BEFORE UPDATE ON public."StoryRevision"
    FOR EACH ROW WHEN (((((old.id IS DISTINCT FROM new.id) OR (old."storyId" IS DISTINCT FROM new."storyId")) OR (old.language IS DISTINCT FROM new.language)) OR (old.definition IS DISTINCT FROM new.definition)))
    EXECUTE FUNCTION public."rejectStoryRevisionEdit"();

CREATE TRIGGER outreach_checkout AFTER INSERT ON public.billing_order
    FOR EACH ROW WHEN ((new.type = 'NEW_PURCHASE'::text))
    EXECUTE FUNCTION public.outreach_business_event();

CREATE TRIGGER outreach_failed AFTER UPDATE ON public.billing_payment
    FOR EACH ROW WHEN (((new.status = 'FAILED'::text) AND (old.status <> 'FAILED'::text)))
    EXECUTE FUNCTION public.outreach_business_event();

CREATE TRIGGER outreach_membership AFTER UPDATE ON public.billing_subscription
    FOR EACH ROW WHEN (((old.starts = new.starts) AND ((new.renewing <> old.renewing) OR ((new.ends <> old.ends) AND (new.ends <= now())))))
    EXECUTE FUNCTION public.outreach_business_event();

CREATE TRIGGER outreach_new_story AFTER INSERT ON public."StoryRevision"
    FOR EACH ROW WHEN (new.published)
    EXECUTE FUNCTION public.outreach_business_event();

CREATE TRIGGER outreach_paywall AFTER INSERT ON public.billing_exposure
    FOR EACH ROW WHEN ((new.kind = 'view'::text))
    EXECUTE FUNCTION public.outreach_business_event();

CREATE TRIGGER outreach_published AFTER UPDATE OF published ON public."StoryRevision"
    FOR EACH ROW WHEN (((NOT old.published) AND new.published))
    EXECUTE FUNCTION public.outreach_business_event();

CREATE TRIGGER outreach_purchase AFTER INSERT ON public.billing_purchase
    FOR EACH ROW
    EXECUTE FUNCTION public.outreach_business_event();

CREATE TRIGGER outreach_refund AFTER UPDATE ON public.billing_purchase
    FOR EACH ROW WHEN (((new.refunded > old.refunded) OR (new.reversed > old.reversed)))
    EXECUTE FUNCTION public.outreach_business_event();

CREATE TRIGGER outreach_registered AFTER INSERT ON public."User"
    FOR EACH ROW
    EXECUTE FUNCTION public.outreach_business_event();

CREATE TRIGGER outreach_reward AFTER INSERT ON public.billing_ledger
    FOR EACH ROW WHEN (((new.kind = 'reward'::text) AND (new.amount > 0)))
    EXECUTE FUNCTION public.outreach_business_event();

CREATE TRIGGER outreach_spent AFTER UPDATE ON public.billing_hold
    FOR EACH ROW WHEN (((new.state = 'settled'::text) AND (old.state <> 'settled'::text) AND (new.charged > 0)))
    EXECUTE FUNCTION public.outreach_business_event();

CREATE TRIGGER outreach_translated AFTER UPDATE OF state ON public."TranslationEdition"
    FOR EACH ROW WHEN (((old.state IS DISTINCT FROM new.state) AND (new.state = ANY (ARRAY['ready'::text, 'error'::text]))))
    EXECUTE FUNCTION public.outreach_business_event();

COMMIT;
