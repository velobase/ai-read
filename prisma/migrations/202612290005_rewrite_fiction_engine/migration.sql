BEGIN;

-- Retire the legacy Pi Durable schema, vector table, and all preview tables cleanly.
DROP SCHEMA IF EXISTS leaf_fiction CASCADE;
DROP TRIGGER IF EXISTS "StoryRevision_immutable" ON "StoryRevision";
DROP FUNCTION IF EXISTS "rejectStoryRevisionEdit"();
DROP TABLE IF EXISTS
  "StoryEmbedding",
  "StorySave",
  "StorySummary",
  "StoryTurn",
  "StoryTree",
  "StorySession",
  "StoryRevision",
  "StoryModel",
  "Story"
CASCADE;
DO $$
BEGIN
  EXECUTE 'DROP EXTENSION IF EXISTS vector';
EXCEPTION
  WHEN insufficient_privilege OR dependent_objects_still_exist THEN NULL;
END;
$$;

CREATE TABLE "Story" (
    "id" TEXT NOT NULL,
    "sort" INTEGER NOT NULL,
    "cover" TEXT NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "Story_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "StoryRevision" (
    "id" TEXT NOT NULL,
    "storyId" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "script" JSONB NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoryRevision_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StoryRevision_storyId_fkey"
        FOREIGN KEY ("storyId") REFERENCES "Story"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "StoryRevision_storyId_language_key"
    ON "StoryRevision"("storyId", "language") WHERE ("published" = true);

CREATE FUNCTION "rejectStoryRevisionEdit"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'StoryRevision % is immutable. Publish a new revision instead.', OLD."id";
END;
$$;

CREATE TRIGGER "StoryRevision_immutable"
BEFORE UPDATE ON "StoryRevision" FOR EACH ROW
WHEN ((OLD."id", OLD."storyId", OLD."language", OLD."script")
      IS DISTINCT FROM (NEW."id", NEW."storyId", NEW."language", NEW."script"))
EXECUTE FUNCTION "rejectStoryRevisionEdit"();

CREATE TABLE "StoryModel" (
    "role" TEXT NOT NULL,
    "baseUrl" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "temperature" DOUBLE PRECISION,
    "reasoningEffort" TEXT,
    "maxTokens" INTEGER,

    CONSTRAINT "StoryModel_pkey" PRIMARY KEY ("role")
);

CREATE TABLE "StoryTree" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "guestHash" TEXT,
    "revisionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoryTree_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StoryTree_owner_check" CHECK (num_nonnulls("userId", "guestHash") = 1),
    CONSTRAINT "StoryTree_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StoryTree_revisionId_fkey"
        FOREIGN KEY ("revisionId") REFERENCES "StoryRevision"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX "StoryTree_userId_idx" ON "StoryTree"("userId");
CREATE INDEX "StoryTree_guestHash_idx" ON "StoryTree"("guestHash");
CREATE INDEX "StoryTree_revisionId_idx" ON "StoryTree"("revisionId");

CREATE TABLE "StoryTurn" (
    "id" TEXT NOT NULL,
    "treeId" TEXT NOT NULL,
    "parentId" TEXT,
    "number" INTEGER NOT NULL,
    "actionId" TEXT NOT NULL,
    "action" TEXT,
    "shortcut" BOOLEAN NOT NULL DEFAULT false,
    "worldState" JSONB NOT NULL,
    "stageCue" JSONB,
    "content" TEXT NOT NULL,
    "choices" TEXT[] NOT NULL,
    "ending" TEXT,
    "metrics" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoryTurn_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StoryTurn_treeId_fkey"
        FOREIGN KEY ("treeId") REFERENCES "StoryTree"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StoryTurn_parentId_fkey"
        FOREIGN KEY ("parentId") REFERENCES "StoryTurn"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "StoryTurn_parentId_actionId_key" ON "StoryTurn"("parentId", "actionId");
CREATE INDEX "StoryTurn_treeId_number_idx" ON "StoryTurn"("treeId", "number");

CREATE TABLE "StorySummary" (
    "turnId" TEXT NOT NULL,
    "treeId" TEXT NOT NULL,
    "throughNumber" INTEGER NOT NULL,
    "publicSummary" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StorySummary_pkey" PRIMARY KEY ("turnId"),
    CONSTRAINT "StorySummary_turnId_fkey"
        FOREIGN KEY ("turnId") REFERENCES "StoryTurn"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StorySummary_treeId_fkey"
        FOREIGN KEY ("treeId") REFERENCES "StoryTree"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "StorySummary_treeId_throughNumber_idx" ON "StorySummary"("treeId", "throughNumber");

CREATE TABLE "StorySave" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "guestHash" TEXT,
    "treeId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "headTurnId" TEXT NOT NULL,
    "turnCount" INTEGER NOT NULL DEFAULT 0,
    "ended" BOOLEAN NOT NULL DEFAULT false,
    "preview" TEXT NOT NULL,
    "activeActionId" TEXT,
    "activeHeadId" TEXT,
    "activeAction" TEXT,
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StorySave_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StorySave_owner_check" CHECK (num_nonnulls("userId", "guestHash") = 1),
    CONSTRAINT "StorySave_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StorySave_treeId_fkey"
        FOREIGN KEY ("treeId") REFERENCES "StoryTree"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StorySave_headTurnId_fkey"
        FOREIGN KEY ("headTurnId") REFERENCES "StoryTurn"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "StorySave_userId_updatedAt_idx" ON "StorySave"("userId", "updatedAt");
CREATE INDEX "StorySave_guestHash_updatedAt_idx" ON "StorySave"("guestHash", "updatedAt");
CREATE INDEX "StorySave_treeId_idx" ON "StorySave"("treeId");

INSERT INTO "Story" ("id", "sort", "cover", "published") VALUES
('rain', 1, '/fiction/rain.jpg', true),
('tide', 2, '/fiction/tide.jpg', true),
('orbit', 3, '/fiction/orbit.jpg', true);

INSERT INTO "StoryRevision" ("id", "storyId", "language", "published", "script") VALUES
(
  gen_random_uuid()::text,
  'rain',
  'zh',
  true,
  $script$
  {
    "catalog": {
      "title": "雨夜来电",
      "genre": "悬疑",
      "blurb": "五年前失踪的姐姐打来电话。她说，她就在我家楼下。"
    },
    "public": {
      "voice": "第一人称“我”，冷峻克制的现实悬疑笔调，聚焦雨声、电流杂音、楼道回响与室内光影等感官细节。",
      "setting": "临江老街春潮巷七号三楼，暴雨夜。我是录音修复师，正把旧物打包准备搬家，客厅旧座机的水晶头已经被搬家师傅拔下。姐姐林青在五年前的旧城大水灾当晚失踪。",
      "visibleCast": "我（录音修复师，对细微环境底噪和说话尾音极敏感）；姐姐林青（习惯把句末最后一个字轻轻咽掉，紧张时指甲会在听筒上轻敲两下）；郑伯（住在楼下的退休夜班电工，认识我们姐弟多年）。",
      "opening": "我正要把客厅那部旧座机装进纸箱，电话响了。\n\n搬家师傅已经把线拔了。那截透明的水晶头就躺在我脚边。\n\n“别开灯。”\n\n我握紧听筒。五年没听见姐姐的声音了，我以为自己早就忘了，直到她轻轻咽掉最后那个字。\n\n“我在楼下。你往窗外看。”\n\n马路对面，那座早该拆掉的电话亭亮着灯。一个穿黄雨衣的女人背对我，手里握着红色的听筒。\n\n她忽然回过头。\n\n“你家窗边站的是谁？”",
      "choices": [
        "拉开窗帘，朝她挥手",
        "轻声问她，今天是哪一天",
        "盯着玻璃上的倒影，慢慢往后退"
      ]
    },
    "secret": {
      "truth": "十年前我们姐弟塞进电话亭投币口的那枚钻孔五角硬币仍卡在机芯里。电话亭那端连接的是五年前水灾当晚的时空，只有两场同频暴雨同时落下时，拔掉线的旧座机才能跨过五年接通。林青在电话亭抬头看见的三楼窗边人影，是五年前水灾夜趁停电潜入三楼找防洪闸备用钥匙记录的人；林青当年正是挂断或冲上楼查探后被困失踪。",
      "clock": "暴雨与跨时空通话倒计时：1）两边雨势一旦错开，电流杂音会吞没通话并彻底断联；2）五年前那端的江水正迅速漫上春潮巷一楼台阶，逼近配电房与电话亭；3）五年前潜入三楼的人随时可能下楼与林青迎面撞上。",
      "hiddenCast": "林青（身处五年前水灾夜）：起初以为电话那头就是同一晚在三楼家里的弟弟，完全不知道两人相隔五年，直到日期、水位、停电或搬家纸箱等矛盾浮现；郑伯：五年前水灾夜的值班电工，当晚曾把配电房和防洪闸钥匙借给熟人并擅离岗位，知道那晚谁上过三楼，被问及时会先支吾掩饰，只有面对具体细节对质才会吐露实情。",
      "endings": "读者可通过核对水位、供电与郑伯的证词拼出五年时间差与当年真相，关键抉择在于有限通话窗口内如何引导林青避开楼道危险、开启防洪闸救下被困街坊，或放下执念完成告别。依据行动代价自然收束为多种结局。"
    }
  }
  $script$::jsonb
),
(
  gen_random_uuid()::text,
  'rain',
  'en',
  true,
  $script$
  {
    "catalog": {
      "title": "The Call in the Rain",
      "genre": "Mystery",
      "blurb": "My sister vanished five years ago. Tonight she called from the booth across the street."
    },
    "public": {
      "voice": "First-person 'I', restrained literary suspense grounded in tactile and acoustic details—rain on glass, line static, stairwell echoes, and dim reflections.",
      "setting": "Third floor of 7 Springtide Lane on the old riverfront during a downpour. I restore audio recordings and am packing to move out; the movers already unplugged my old landline. My older sister Qing disappeared on the night of the flood five years ago.",
      "visibleCast": "I (an audio restorationist attuned to background noise and vocal habits); Qing (my older sister, who swallows the last syllable of sentences and taps the receiver twice with a fingernail when nervous); Mr Zheng (the retired night-shift electrician living downstairs).",
      "opening": "I was lowering the old landline into a moving box when it rang.\n\nThe movers had unplugged it. The clear plastic jack lay at my feet.\n\n“Leave the lights off.”\n\nMy fingers closed around the receiver. Five years since I’d heard my sister’s voice. I thought I’d forgotten it, until she swallowed the last syllable.\n\n“I’m downstairs. Look out the window.”\n\nAcross the street, a light burned in the phone booth the city had meant to tear down. A woman in a yellow raincoat stood with her back to me, a red receiver pressed to her ear.\n\nShe turned.\n\n“Who’s that at your window?”",
      "choices": [
        "Pull the curtain aside and wave",
        "Ask her quietly what day it is",
        "Watch the reflection in the glass as I back away"
      ]
    },
    "secret": {
      "truth": "Ten years ago Qing and I jammed a coin with a hole drilled through its center into that payphone. The booth is five years in the past, on the night of the flood; the unplugged landline connects across the five-year gap only while both rainstorms overlap. The figure Qing sees at the third-floor window is someone inside our apartment five years ago searching for the floodgate key log; Qing vanished that night when she rushed upstairs to confront them as the water rose.",
      "clock": "Storm and connection countdown: 1) static thickens whenever either storm eases, threatening permanent disconnection; 2) five years ago, river water is climbing the ground-floor steps toward the switchroom and phone booth; 3) the intruder upstairs five years ago is about to descend the stairs.",
      "hiddenCast": "Qing (five years in the past): initially believes she is speaking to me on that same flood night and does not know five years have passed until dates, water levels, or room details clash; Mr Zheng: the duty electrician on the night of the flood, who lent out the switchroom and floodgate keys and left his post—he deflects vague questions out of guilt unless confronted with specific evidence.",
      "endings": "Let the reader uncover the five-year gap and the floodgate secret through sound, water levels, and Mr Zheng's testimony, then choose how to warn Qing, save trapped neighbors, or part ways before the storm breaks. Pay off consequences across distinct endings."
    }
  }
  $script$::jsonb
),
(
  gen_random_uuid()::text,
  'tide',
  'zh',
  true,
  $script$
  {
    "catalog": {
      "title": "退潮邮局",
      "genre": "奇幻",
      "blurb": "小岛每天只出现一小时。今天，最后一封信寄给明天的我。"
    },
    "public": {
      "voice": "第一人称“我”，温柔轻快、略带冷面幽默的奇幻文学语调，带着海风咸味与潮水回涨的紧迫感。",
      "setting": "一座每天仅在大退潮时浮出海面一小时的礁石小岛，岛上有一间屋顶长满藤壶的邮局。我是刚接手邮船的船长，熟记整片海域每座灯塔的灯号。邮袋里只剩最后一封我自己笔迹的信，收件人是“明天的我”，背面湿墨写着：千万别让阿澄记起我。",
      "visibleCast": "我（新接手邮船的船长，熟悉灯塔灯号、潮汐表与船缆活结）；阿澄（岛上唯一的年轻邮差，湿漉漉地从烟囱里探出头，自称头一回见我，却顺手递来一杯不加糖的热红茶）。",
      "opening": "灯塔从水里冒出来的时候，我的船底蹭到了邮局的屋顶。\n\n瓦片哗啦啦掉了一片。一个湿漉漉的年轻人从烟囱里探出头来，手里端着两杯茶。\n\n“头一回见面，就得请你赔个屋顶。”他把没放糖的那杯递给我。\n\n邮袋里只剩最后一封信。信封上是我的笔迹。\n\n收件人：明天的我。\n\n背面还有一行小字，墨水没干。\n\n千万别让阿澄记起我。",
      "choices": [
        "问他是不是叫阿澄",
        "把信举到灯塔的光里",
        "先系好缆绳，上屋顶帮忙"
      ]
    },
    "secret": {
      "truth": "退潮邮局可以把信寄往过去或未来的日子，但邮资是“寄件人与收件人共有的一段记忆”——信件一旦盖戳寄出，两人脑海中对应的共同记忆就会被抹除。我和阿澄其实相识多年；此前为了在一次海底风暴中救下随邮局沉没的阿澄，我们反复互寄跨日信件，把彼此相识的记忆一段段当成邮资用光了。若阿澄强行记起全部过往，邮局契约逆转会让他无法在退潮时浮上海面；昨天的我在彻底遗忘前写下这封警告信。",
      "clock": "一小时退潮倒计时：海水很快开始回涨，依次漫过礁石浅滩 → 邮局门阶 → 邮筒底座 → 窗台与屋檐；若在灯塔没入水面前仍未解缆离岛，邮船会被漩涡困住。",
      "hiddenCast": "阿澄：大脑里关于“我”的明确记忆确实已被历次邮资抹净，真心以为今天是初次见面；但他的肌肉记忆和旧账本折痕仍在（下意识知道我不放糖、熟知我系缆绳的手法），口袋里还装着一枚没舍得当邮资寄走的旧灯塔铜哨。他对那封未干的信既好奇又本能遵守邮差不私拆信的规矩。",
      "endings": "读者可通过茶味、账本缺页、灯塔灯号与信件细节拼出邮资的代价，决定是盖戳寄信、拒付记忆邮资、用灯号/器物留下不靠大脑记忆的约定，还是带阿澄在涨潮前做新的选择，自然通往温暖或隽永的结局。"
    }
  }
  $script$::jsonb
),
(
  gen_random_uuid()::text,
  'tide',
  'en',
  true,
  $script$
  {
    "catalog": {
      "title": "The Low Tide Post",
      "genre": "Fantasy",
      "blurb": "The island surfaces for an hour a day. My last letter is addressed to tomorrow’s me."
    },
    "public": {
      "voice": "First-person 'I', warm, nimble literary fantasy with dry humor, salt air, and the quiet urgency of an incoming tide.",
      "setting": "A tiny island and barnacle-roofed post office that rise from the sea for one hour at low tide. I have just taken over the mail boat and know every lighthouse signal along the coast. One letter remains in my mailbag in my own handwriting, addressed to 'me, tomorrow', with a wet note on the back: Whatever you do, don't let Cheng remember me.",
      "visibleCast": "I (captain of the mail boat, well-versed in lighthouse flashes, tide tables, and knots); Cheng (the island's lone young postman, popping dripping wet out of the chimney, claiming we have never met while handing me unsweetened black tea).",
      "opening": "When the lighthouse came up out of the sea, my keel scraped the post office roof.\n\nTiles went clattering into the water. A dripping young man poked his head out of the chimney, holding two cups of tea.\n\n“Just met you and you already owe me a roof.” He handed me the cup without sugar.\n\nOne envelope remained in the mailbag. I recognized my handwriting.\n\nTo me, tomorrow.\n\nA note on the back was still wet.\n\nWhatever you do, don’t let Cheng remember me.",
      "choices": [
        "Ask if his name is Cheng",
        "Hold the letter up to the lighthouse beam",
        "Tie up the boat and help fix the roof"
      ]
    },
    "secret": {
      "truth": "The Low Tide Post delivers letters across days, but postage is paid in a shared memory between sender and addressee—once postmarked, that memory vanishes from both minds. Cheng and I have known each other for years; to save him from a storm that sank the post office, we spent our shared history letter by letter as postage. If Cheng recovers the full memory of us, the postal pact reverses and binds him beneath high tide. Yesterday's me wrote this final warning right before forgetting.",
      "clock": "One-hour low-tide window: the sea turns and climbs the reef → post office threshold → pillar box base → windowsills and eaves; if the mail boat stays past submergence, the undertow traps the hull.",
      "hiddenCast": "Cheng: genuinely believes we just met because his explicit memories of me were spent as postage, yet his habits remember—pouring unsweetened tea, anticipating my knots, and carrying an unmailed brass lighthouse whistle in his coat. He is curious about the letter but respects postal rules.",
      "endings": "Let the cost of postage emerge through tea, ledger gaps, and lighthouse codes. Allow the captain to withhold the letter, invent external ways of remembering through signals and objects, or choose a new beginning with Cheng before the tide closes over the roof."
    }
  }
  $script$::jsonb
),
(
  gen_random_uuid()::text,
  'orbit',
  'zh',
  true,
  $script$
  {
    "catalog": {
      "title": "第七次日落",
      "genre": "科幻",
      "blurb": "撤离前夕，无人值守的天线收到了我的求救信号。"
    },
    "public": {
      "voice": "第一人称“我”，扎实克制的硬科幻笔触，兼具机械维修的真实触感与环星荒原的辽阔孤寂。",
      "setting": "环星卫星上的荒原地面观测站撤离日。我是最后留守地面的维修工程师季遥，刚拧下最后一颗螺丝关闭地面站，等待轨道上的领航员秦墨驾救生艇降落接应。身后已断电的抛物面天线忽然缓慢转向山脊，头盔里传来我自己急促喘息的声音警告秦墨千万别降落。",
      "visibleCast": "我（季遥，地面站维修工程师，熟悉天线伺服机械、备用电源与峡谷地质）；秦墨（在轨道救生艇待命的领航员，语气轻松但极重情义，训练时曾为救我违规返航）；站内电脑（严格按传感器字面输出遥测读数）。",
      "opening": "我拧下最后一颗螺丝，整座山谷安静下来。\n\n“地面站已关闭。”我向轨道报告。\n\n秦墨吹了声口哨。“下班了，季工。抬头。”\n\n救生艇划过行星光环，在天幕上留下一道粉白的线。就在这时，身后那面断了电的天线缓缓转向了我。\n\n头盔里传来一阵急促的喘息。\n\n“秦墨，别降落。听见没有？别来接我。”\n\n是我的声音。",
      "choices": [
        "让秦墨先在上空盘旋",
        "把天线重新接上电源",
        "沿着天线指向的山脊搜寻"
      ]
    },
    "secret": {
      "truth": "观测站山谷存在周期性引力电波回声：每隔七次日落的潮汐峰值，富磁岩层会将未来约四十分钟内发出的定向无线电折返至当下。警告声来自四十分钟后的我自己——救生艇剩余燃料仅够一次降落与入轨，若按原计划降落在谷底停机坪，反推引擎震动会触发日落潮汐松动的北坡冰岩大滑坡掩埋停机坪；断电天线之所以转动，是站内应急电容余电驱动它锁定了山脊高处的反射信标方位。",
      "clock": "第七次日落与燃料窗口倒计时：气态巨行星光环阴影正扫过山谷，日落潮汐引发的地下微震逐级增强，同时轨道救生艇盘旋等待的推进剂余量不断逼近单程返航红线。",
      "hiddenCast": "秦墨（轨道救生艇内）：未收到地面近场定向回声，只听到季遥的主频道通话；一旦察觉季遥遇险且不说清物理原因，他会不顾燃料红线强行冲下谷底救人。站内电脑：无主观意图，存有前六次日落的地震仪曲线、应急电容放电记录与救生艇燃料载荷算式，需通电或定向查询才会报出原始数据。",
      "endings": "读者可通过排查电容回路、地震遥测与山脊方位推导出未来回声与滑坡因果，说服秦墨放弃谷底停机坪、改在稳固山脊悬停接驳或果断弃置重载设备，在日落滑坡与燃料耗尽前兑现两人的承诺。"
    }
  }
  $script$::jsonb
),
(
  gen_random_uuid()::text,
  'orbit',
  'en',
  true,
  $script$
  {
    "catalog": {
      "title": "The Seventh Sunset",
      "genre": "Science fiction",
      "blurb": "On evacuation day a dead antenna picks up a distress call in my own voice."
    },
    "public": {
      "voice": "First-person 'I', grounded literary science fiction pairing tangible mechanical detail with vast planetary solitude.",
      "setting": "Evacuation day at a remote valley observatory on a moon of a ringed planet. I am Yao, the maintenance engineer who just powered down the ground station as pilot Mo descends from orbit in the shuttle. Behind me, the disconnected dish swings slowly toward the ridge, and a breathless transmission in my own voice warns Mo not to land.",
      "visibleCast": "I (Yao, maintenance engineer versed in dish servos, backup circuits, and valley terrain); Mo (the shuttle pilot in orbit—easygoing on comms, fiercely loyal, once broke regulations in training to turn back for me); Station computer (reports raw telemetry literally).",
      "opening": "I backed out the last screw and the whole valley fell silent.\n\n“Ground station offline,” I reported to orbit.\n\nMo whistled. “Clock out, Yao. Look up.”\n\nThe shuttle cut across the rings, trailing a pale pink thread. Behind me, the dish I’d just disconnected swung slowly around to face me.\n\nSomeone was panting in my helmet.\n\n“Mo, don’t land. Do you copy? Don’t come for me.”\n\nIt was my voice.",
      "choices": [
        "Ask Mo to hold above the valley",
        "Reconnect the antenna",
        "Search the ridge along the dish’s bearing"
      ]
    },
    "secret": {
      "truth": "Every seventh sunset, tidal alignment and magnetized canyon strata bend directional radio waves backward from roughly forty minutes in the future. The distress call is my future self: the shuttle carries fuel for only one descent-and-ascent burn, and touching down on the valley pad triggers a tidal ice-rock landslide from the north wall due to thruster vibration. Residual charge in an emergency capacitor slewed the dish toward the high ridge relay bearing where the future call was transmitted.",
      "clock": "Seventh-sunset and fuel countdown: the ringed planet's shadow creeps across the valley floor, subsurface tremors intensify toward the tidal peak, and Mo's orbital hold burns precious reaction mass toward the single-trip bingo line.",
      "hiddenCast": "Mo (in the shuttle): did not hear the short-range directional echo in Yao's helmet; if Yao sounds endangered without concrete telemetry proof, Mo's instinct is to dive straight to the valley pad regardless of regulations. Station computer: holds historical seven-sunset seismographs, capacitor discharge logs, and fuel-margin tables, reported strictly when powered or queried.",
      "endings": "Let the reader piece together the future echo, landslide trigger, and fuel constraint from hardware clues and telemetry, then coordinate an alternate ridge pickup or weight jettison with Mo to fulfill their promise before sunset."
    }
  }
  $script$::jsonb
);

COMMIT;
