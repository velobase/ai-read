-- CreateTable
CREATE TABLE "Story" (
    "id" TEXT NOT NULL,
    "sort" INTEGER NOT NULL,
    "cover" TEXT NOT NULL,
    "editions" JSONB NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "Story_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StoryModel" (
    "id" TEXT NOT NULL,
    "baseUrl" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "parameters" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "StoryModel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StorySession" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "guestHash" TEXT,
    "storyId" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "definition" JSONB NOT NULL,
    "name" TEXT NOT NULL,
    "headId" TEXT NOT NULL,
    "generating" TEXT,
    "heartbeat" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StorySession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StoryTurn" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "parentId" TEXT,
    "number" INTEGER NOT NULL,
    "actionId" TEXT NOT NULL,
    "action" TEXT,
    "content" TEXT NOT NULL,
    "choices" TEXT[],
    "ending" TEXT,
    "memory" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoryTurn_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StorySession_userId_updatedAt_idx" ON "StorySession"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX "StorySession_guestHash_updatedAt_idx" ON "StorySession"("guestHash", "updatedAt");

-- CreateIndex
CREATE INDEX "StoryTurn_parentId_idx" ON "StoryTurn"("parentId");

-- CreateIndex
CREATE UNIQUE INDEX "StoryTurn_sessionId_actionId_key" ON "StoryTurn"("sessionId", "actionId");

-- AddForeignKey
ALTER TABLE "StorySession" ADD CONSTRAINT "StorySession_storyId_fkey" FOREIGN KEY ("storyId") REFERENCES "Story"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StorySession" ADD CONSTRAINT "StorySession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryTurn" ADD CONSTRAINT "StoryTurn_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "StorySession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryTurn" ADD CONSTRAINT "StoryTurn_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "StoryTurn"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "StorySession" ADD CONSTRAINT "StorySession_owner_check"
    CHECK (num_nonnulls("userId", "guestHash") = 1);
ALTER TABLE "StorySession" ADD CONSTRAINT "StorySession_head_fkey"
    FOREIGN KEY ("headId") REFERENCES "StoryTurn"("id") DEFERRABLE INITIALLY DEFERRED;

-- 原创故事。目录只向客户端提供公开书目信息，私有设定只在服务端使用。
INSERT INTO "Story" ("id","sort","cover","published","editions") VALUES
('rain',1,'/fiction/rain.jpg',true,$story$
{
  "zh":{
    "title":"雨夜来电","genre":"悬疑","blurb":"五年前失踪的姐姐打来电话。她说，她就在我家楼下。",
    "premise":"临江老街的暴雨夜。十年前我们给电话亭的投币口塞过一枚从中间钻了孔的五角硬币。五年前姐姐在旧城水灾中失踪，今晚她借停用的电话亭接通我家的座机。",
    "characters":"我，住在春潮巷七号三楼的录音修复师。姐姐林青习惯把一句话的末尾说得很轻，紧张时会用指甲敲两下。老邻居郑伯是当年值夜班的电工，知道那晚谁把防洪闸的钥匙带走了。",
    "direction":"从日常声响中展开悬疑。电话亭与楼上相差五年，通话只有在两场暴雨同时落下时才能接通。让读者通过水位、停电和邻居的证词逐渐发现时间差。关键抉择是如何救下被困的人以及是否改变姐姐的选择。每种行动都应有后果，允许多种合理结局。",
    "opening":"我正要把客厅那部旧座机装进纸箱，电话响了。\n\n搬家师傅已经把线拔了。那截透明的水晶头就躺在我脚边。\n\n“别开灯。”\n\n我握紧听筒。五年没听见姐姐的声音了，我以为自己早就忘了，直到她轻轻咽掉最后那个字。\n\n“我在楼下。你往窗外看。”\n\n马路对面，那座早该拆掉的电话亭亮着灯。一个穿黄雨衣的女人背对我，手里握着红色的听筒。\n\n她忽然回过头。\n\n“你家窗边站的是谁？”",
    "choices":["拉开窗帘，朝她挥手","轻声问她，今天是哪一天","盯着玻璃上的倒影，慢慢往后退"]
  },
  "en":{
    "title":"The Call in the Rain","genre":"Mystery","blurb":"My sister vanished five years ago. Tonight she called from the booth across the street.",
    "premise":"A rainstorm on the old riverfront. Ten years ago we jammed a coin with a hole in its center into the payphone. My sister disappeared during a flood five years ago. Tonight she calls my disconnected landline.",
    "characters":"I restore audio recordings and live on the third floor at 7 Springtide Lane. My older sister Qing swallows the last syllable of a sentence and taps twice with a fingernail when nervous. Mr Zheng, the retired electrician next door, knows who took the floodgate key that night.",
    "direction":"Build a mystery out of ordinary sounds. The phone booth is five years in the past. The line connects only while both rainstorms overlap. Let the reader discover the gap through water levels, power failures and witnesses. Who can be saved, and will Qing make the same choice this time? Follow consequences toward multiple possible endings.",
    "opening":"I was lowering the old landline into a moving box when it rang.\n\nThe movers had unplugged it. The clear plastic jack lay at my feet.\n\n“Leave the lights off.”\n\nMy fingers closed around the receiver. Five years since I’d heard my sister’s voice. I thought I’d forgotten it, until she swallowed the last syllable.\n\n“I’m downstairs. Look out the window.”\n\nAcross the street, a light burned in the phone booth the city had meant to tear down. A woman in a yellow raincoat stood with her back to me, a red receiver pressed to her ear.\n\nShe turned.\n\n“Who’s that at your window?”",
    "choices":["Pull the curtain aside and wave","Ask her quietly what day it is","Watch the reflection in the glass as I back away"]
  }
}
$story$::jsonb),
('tide',2,'/fiction/tide.jpg',true,$story$
{
  "zh":{
    "title":"退潮邮局","genre":"奇幻","blurb":"小岛每天只出现一小时。今天，最后一封信寄给明天的我。",
    "premise":"一座退潮时升出海面的小岛，一间可以把信寄往别的日子的邮局。每次寄信都会用掉寄件人和收件人共有的一段记忆。",
    "characters":"我是刚接手邮船的船长，记得每座灯塔的灯号。阿澄是岛上唯一的邮差，他总在自称第一次见我时给我带一杯不加糖的红茶。",
    "direction":"以温柔幽默和潮水的紧迫感推进。让寄信的代价通过细节浮现，船长有权拒绝寄信或另找办法保留记忆。核心牵挂是两人一次次重新相识的原因。",
    "opening":"灯塔从水里冒出来的时候，我的船底蹭到了邮局的屋顶。\n\n瓦片哗啦啦掉了一片。一个湿漉漉的年轻人从烟囱里探出头来，手里端着两杯茶。\n\n“头一回见面，就得请你赔个屋顶。”他把没放糖的那杯递给我。\n\n邮袋里只剩最后一封信。信封上是我的笔迹。\n\n收件人：明天的我。\n\n背面还有一行小字，墨水没干。\n\n千万别让阿澄记起我。",
    "choices":["问他是不是叫阿澄","把信举到灯塔的光里","先系好缆绳，上屋顶帮忙"]
  },
  "en":{
    "title":"The Low Tide Post","genre":"Fantasy","blurb":"The island surfaces for an hour a day. My last letter is addressed to tomorrow’s me.",
    "premise":"An island rises from the sea at low tide. Its post office sends letters across time. Postage costs a memory shared by sender and addressee.",
    "characters":"I have just taken over the mail boat. I know every lighthouse signal. Cheng, the island’s only postman, brings me unsweetened tea each time he claims we have just met.",
    "direction":"Keep the humor gentle and the tide urgent. Reveal the cost of postage through details. The captain can withhold a letter or invent a way of remembering. Discover why these two keep meeting for the first time.",
    "opening":"When the lighthouse came up out of the sea, my keel scraped the post office roof.\n\nTiles went clattering into the water. A dripping young man poked his head out of the chimney, holding two cups of tea.\n\n“Just met you and you already owe me a roof.” He handed me the cup without sugar.\n\nOne envelope remained in the mailbag. I recognized my handwriting.\n\nTo me, tomorrow.\n\nA note on the back was still wet.\n\nWhatever you do, don’t let Cheng remember me.",
    "choices":["Ask if his name is Cheng","Hold the letter up to the lighthouse beam","Tie up the boat and help fix the roof"]
  }
}
$story$::jsonb),
('orbit',3,'/fiction/orbit.jpg',true,$story$
{
  "zh":{
    "title":"第七次日落","genre":"科幻","blurb":"撤离前夕，无人值守的天线收到了我的求救信号。",
    "premise":"环星的荒原观测站即将撤离。地表每隔七次日落发生一次引力回声，电波会沿山谷从未来折返。救生艇的燃料只够往返一次。",
    "characters":"我是维修工程师季遥。领航员秦墨在轨道上等我，曾在训练时为我违规返航。站内电脑只会忠实转述遥测数据。",
    "direction":"写出真实的修理细节和辽阔的孤独感。电波中的我正在警告一场山体滑坡。让读者判断信号的时间和意图，决定是否相信同伴、改变撤离路线。结局要兑现他们做过的承诺。",
    "opening":"我拧下最后一颗螺丝，整座山谷安静下来。\n\n“地面站已关闭。”我向轨道报告。\n\n秦墨吹了声口哨。“下班了，季工。抬头。”\n\n救生艇划过行星光环，在天幕上留下一道粉白的线。就在这时，身后那面断了电的天线缓缓转向了我。\n\n头盔里传来一阵急促的喘息。\n\n“秦墨，别降落。听见没有？别来接我。”\n\n是我的声音。",
    "choices":["让秦墨先在上空盘旋","把天线重新接上电源","沿着天线指向的山脊搜寻"]
  },
  "en":{
    "title":"The Seventh Sunset","genre":"Science fiction","blurb":"On evacuation day a dead antenna picks up a distress call in my own voice.",
    "premise":"We are evacuating an observatory on a moon of a ringed planet. Every seventh sunset a gravitational echo bends radio signals back from the future along the valley. The shuttle has fuel for one trip.",
    "characters":"I am Yao, a maintenance engineer. Mo, the pilot in orbit, once broke regulations to turn back for me in training. The station computer reports telemetry literally.",
    "direction":"Root the solitude in tangible repairs. The voice is warning of a landslide. Let the reader determine when and why the signal was sent, decide whether to trust Mo and change the evacuation route. Pay off promises in the ending.",
    "opening":"I backed out the last screw and the whole valley fell silent.\n\n“Ground station offline,” I reported to orbit.\n\nMo whistled. “Clock out, Yao. Look up.”\n\nThe shuttle cut across the rings, trailing a pale pink thread. Behind me, the dish I’d just disconnected swung slowly around to face me.\n\nSomeone was panting in my helmet.\n\n“Mo, don’t land. Do you copy? Don’t come for me.”\n\nIt was my voice.",
    "choices":["Ask Mo to hold above the valley","Reconnect the antenna","Search the ridge along the dish’s bearing"]
  }
}
$story$::jsonb);
