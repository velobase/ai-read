BEGIN;

ALTER TABLE public."Story" ADD COLUMN "deleted_at" timestamptz(3);

-- Removal is independent of publication. Keep test saves and immutable revisions intact.
UPDATE public."Story" SET deleted_at = CURRENT_TIMESTAMP
WHERE id IN ('rain', 'tide', 'orbit') AND deleted_at IS NULL;

-- Store the actual object key so new covers can be published from the admin console.
UPDATE public."Story" AS s SET cover = mapping.key FROM (VALUES
    ('/fiction/rain.jpg', 'fiction/ce7c159a923f9217adbc960b30ade1787015838f1687113e2292d496308e4ff1/rain.jpg'),
    ('/fiction/tide.jpg', 'fiction/5408480183ee8c181b6d9b6ecc26c713932764dbfe7844776a8731d7d4e6b5f8/tide.jpg'),
    ('/fiction/orbit.jpg', 'fiction/894e700e6d7f94afb53a3cab84c6fad9fa961c510e884f6fb77d34a830c6e454/orbit.jpg')
) AS mapping(path, key) WHERE s.cover = mapping.path;

INSERT INTO public."Story" (id, sort, cover, published) VALUES
    ('wukong', 1, 'fiction/52217bbcacdf15c5becf777e1389aaf8063274ca9f091c89c79b70097c76f7ee/wukong.jpg', true),
    ('alice', 2, 'fiction/0e765dbb1bd1cc9b37e980c3b3541b2da7a837dd693a28e688a892300b6fe950/alice.jpg', true),
    ('holmes', 3, 'fiction/5e4fc2e5c730405863a4ee139e745eca30bdf609717eed4e55b4b25ecc43c8f5/holmes.jpg', true),
    ('nautilus', 4, 'fiction/cec7ddd44aa6d995bda73493f90fc19dfe1eb66997c632f8166e25e7579361fd/nautilus.jpg', true),
    ('red-chamber', 5, 'fiction/9a209e030837a66a92479e1ba4d8ede31e2da7322165bda59659d3b32b3b2d2d/red-chamber.jpg', true),
    ('monte-cristo', 6, 'fiction/842798f41134f488752645b6c4eda1d051172c7abbdf5758709848aca8b8274d/monte-cristo.jpg', true),
    ('pride', 7, 'fiction/8d2187504872ee751142527b21cbc13a3c3d9c51e076ae453c96e3da18ae722e/pride.jpg', true),
    ('three-kingdoms', 8, 'fiction/6f3c9e29801da27b213cb73600840aa93664b6ece66cb90a33bc3f90c2fc0b67/three-kingdoms.jpg', true),
    ('frankenstein', 9, 'fiction/0fd6d0f8cec6560576be82818cd82614e00b0a6fdf2aa92531f677b6fe962ddd/frankenstein.jpg', true),
    ('treasure', 10, 'fiction/a612f0c64bbf5adc2c3560bcf96577e0bc590bb01dced4793e58c21b31384408/treasure.jpg', true);

-- New first-person adaptations of the original public-domain works.
INSERT INTO public."StoryRevision" (id, "storyId", language, definition, published) VALUES
    ('f4936b8f-b1a4-4323-a5ec-6da8b300f92a', 'wukong', 'zh', $story${
  "title": "西游记",
  "genre": "神魔",
  "blurb": "满天神仙都吃得我园里的桃，怎么偏没请我入席？",
  "choices": [
    "请仙女引路，我要当面问问王母",
    "变作一颗蟠桃，混进最上头那只花篮",
    "在园里另摆一席，专请那些没座的神仙"
  ],
  "opening": "老孙变作个二寸长的小人儿，在一颗大桃子背阴的那一面睡得正香。忽见五根白生生的指头探进叶底，险些连我带桃一并掐了去。\n\n我翻个身，落地现了本相。七个提篮的仙女唬得挤成一团，说是王母要开蟠桃会，差她们来摘果子。\n\n这倒好。我拣块石头坐下，翘起一条腿，问今年都请了谁。\n\n她们从西天数到东海。我掏了三回耳朵，连八百年不曾出过门的老相识都听到了，却没听见齐天大圣四个字。\n\n“还有哩？”\n\n为首的姑娘屈着指头又算了一遍，抬眼瞧瞧我，轻声道：“大圣，数完了。”\n\n一颗熟桃啪嗒掉在我脚边。七个姑娘，竟没一个弯腰来捡。",
  "premise": "我是孙悟空，受封齐天大圣，奉命掌管蟠桃园。园中最好的桃子已有许多进了我的肚皮。七仙女奉命来采果，口述的宾客里没有我。她们还未离园，宴会也尚未开始。",
  "direction": "用我爱夸口、爱说笑的口吻写受冷落的滋味。让每种变化术都有能瞒过的人和可能露馅的细节。桃子短缺、仙女交差和我的体面同时牵动局面。我能讨个说法、给小神争一席，也能闹翻天庭。别预定结局。",
  "characters": "我曾因弼马温官小负气出走，最恨别人拿空名哄我。七仙女知道采摘差事和听来的宾客名目，不掌请帖，也不知王母的心意。土地熟悉园中果数，怕上头问责。王母远在瑶池，我得亲自打听她的打算。"
}$story$::jsonb, true),
    ('01065dbf-bd25-4c41-83af-5ba69f24f9e5', 'wukong', 'en', $story${
  "title": "Journey to the West",
  "genre": "Mythic adventure",
  "blurb": "I tend Heaven’s peaches. Why am I missing from the guest list?",
  "choices": [
    "Ask the maidens to take me straight to the Queen Mother",
    "Turn into a peach and slip into the top basket",
    "Throw my own feast for every god left off the list"
  ],
  "opening": "I had shrunk myself to the length of a thumb and was enjoying a splendid nap on the shady side of a peach when five pale fingers poked through the leaves and very nearly picked us both.\n\nI somersaulted down and landed at my proper size. Seven maidens with flower baskets huddled together. The Queen Mother, they explained, had sent them to gather fruit for her Peach Banquet.\n\nExcellent. I sat on a rock, crossed one leg over the other and asked who was coming.\n\nThey worked their way from the Western Heaven to the Eastern Sea. I cleaned out my ears three times. I heard the names of old friends who hadn’t set foot outside in eight hundred years. Never once did I hear “Great Sage Equal to Heaven.”\n\n“And who else?”\n\nThe eldest counted again on her fingers. She looked up at me. “That’s everyone, Great Sage.”\n\nA ripe peach dropped at my feet. Of the seven, not one bent to pick it up.",
  "premise": "I am Sun Wukong, the Great Sage Equal to Heaven, keeper of the celestial peach orchard. I have eaten a good many of the finest peaches myself. Seven maidens have come to harvest fruit for the banquet. My name is missing from the list they recited. They are still here, and the feast has yet to begin.",
  "direction": "Let my boasts and jokes betray how much the slight stings. Give each transformation a useful deception and a tell. Balance the missing fruit, the maidens’ duty and my pride. I might win an explanation, make room for lesser gods or turn Heaven upside down. Let my choices decide.",
  "characters": "I once walked out on my job in the heavenly stables when I learned how lowly it was. Empty titles still rankle. The maidens know their orders and the names they heard, but have no say in invitations. The local earth god knows the fruit count and fears an inquiry. The Queen Mother is at the Jade Pool. Her reasons are unknown to me."
}$story$::jsonb, true),
    ('16e1b58f-195d-42bd-840f-1cdeb2da3725', 'alice', 'zh', $story${
  "title": "爱丽丝梦游仙境",
  "genre": "奇幻冒险",
  "blurb": "一只戴怀表的白兔，请我作证它没有迟到。",
  "choices": [
    "趁钟声未停，跟白兔钻进篱笆下的洞",
    "请它借我看看怀表，问清究竟要赴谁的约",
    "拉拉姐姐的衣袖，请她也来做个证人"
  ],
  "opening": "河边热得连雏菊也打起了瞌睡。我把下巴搁在姐姐的膝头，正盘算编一条花环值不值得坐起身来，一只白兔从我的裙边跑过，踩了我一脚。\n\n“对不起，小姐，实在赶不及了！”\n\n我说了声“没关系”。它从背心口袋里掏出一只银怀表，啪地弹开表盖。我这才想到，方才说“没关系”的时候，我竟丝毫没觉得有哪儿不对。\n\n“小姐，”它又折回来，胡须上还粘着一粒草籽，“倘若有人问起，您肯作证，您见到我时还不到三点吗？”\n\n远处教堂的钟恰好敲了两下。白兔竖起耳朵，把表面转向我。两根针都直直地指着十二。\n\n我等着听第三下。它也等着，一只脚已经探进了篱笆底下的洞里。",
  "premise": "夏日的英国河岸，姐姐正在树下读书。爱丽丝头一回遇见会说话的白兔。它急着赶路，请爱丽丝替它作证，却没说三点有什么要紧。教堂的钟声与怀表上的时刻似乎合不起来。篱笆下的洞通往一个自有规矩的地下世界。",
  "direction": "始终由爱丽丝用第一人称讲述。让她拿学过的算术、礼节和字面意思去推理，越是讲道理越能引出有趣的麻烦。让白兔记住她究竟答应了什么，证词以后可能被人追问。她若留在河岸，先让她的调查或求助产生结果。沿途的大小变化、茶会和纸牌宫廷随探索自然出现，不预告梦的结局。",
  "characters": "我叫爱丽丝，好奇、讲礼貌，也爱纠正旁人的用词，害怕时会小声劝自己。姐姐正在看一本没有插图的书，未必留意脚边的动静。白兔衣着体面，惧怕得罪地位高的人，慌乱中仍十分在乎称呼和规矩。"
}$story$::jsonb, true),
    ('8bc2ab1e-d873-4f7d-939c-4342b8ee2659', 'alice', 'en', $story${
  "title": "Alice’s Adventures in Wonderland",
  "genre": "Fantasy",
  "blurb": "A rabbit with a watch wants my word that he isn’t late.",
  "choices": [
    "Follow him into the hole before the clock can strike again",
    "Ask to examine his watch and find out whom he’s meeting",
    "Tug my sister’s sleeve and ask her to be a witness too"
  ],
  "opening": "It was so hot by the river that even the daisies were nodding off. I had my chin on my sister’s knee and was working out whether a daisy chain would be worth sitting up for, when a White Rabbit ran over my skirt and trod on my foot.\n\n“Beg pardon, miss! Dreadfully behind!”\n\n“Quite all right,” I said. He took a silver watch out of his waistcoat pocket and snapped it open. Only then did it occur to me how very odd it was that I’d found nothing odd in saying “Quite all right.”\n\n“Miss,” he said, doubling back with a grass seed still caught in his whiskers, “if anybody asks, will you bear witness that when you saw me it was well before three?”\n\nJust then the church clock struck twice. The Rabbit pricked up his ears and turned the watch round for me to see. Both hands pointed straight up at twelve.\n\nI waited for the third stroke. So did he, with one foot already down a hole under the hedge.",
  "premise": "On a summer afternoon by an English river, my sister is reading under a tree. This is my first encounter with a talking rabbit. He has asked for my testimony without explaining why three o’clock matters. His watch and the church clock appear to disagree. The hole leads underground to a country with peculiar rules of its own.",
  "direction": "Keep Alice’s first-person voice. Let schoolroom arithmetic, good manners and a very literal ear lead her into increasingly funny difficulties. Remember precisely what she promises the Rabbit. Someone may want her evidence later. If she stays above ground, follow her inquiry there. Changes of size, a tea party and the playing-card court can grow out of her explorations. Keep the nature of the adventure a mystery to her.",
  "characters": "I am Alice, curious, generally polite and fond of correcting other people’s words. When frightened I give myself advice. My sister is absorbed in a book without pictures and may have missed the commotion at her feet. The White Rabbit is terribly anxious to please his social superiors and particular about etiquette even in a panic."
}$story$::jsonb, true),
    ('e07088ef-c40d-4cf4-b9b0-55791c62ee31', 'holmes', 'zh', $story${
  "title": "福尔摩斯探案集·红发会",
  "genre": "侦探推理",
  "blurb": "福尔摩斯的手杖敲了三下，我却听见了第四声。",
  "choices": [
    "请福尔摩斯再敲一次，俯身细听回声从哪儿来",
    "装作急着找路，趁机打量来开门的伙计",
    "绕到广场背后，查清哪家店与当铺共用后墙"
  ],
  "opening": "红发会今晨宣告解散，杰贝兹·威尔逊先生每周四镑的好差事也随之告吹。听这位当铺老板在贝克街讲了半天，我仍想不通，谁肯花这笔钱，请他每天抄四小时的《大英百科全书》。\n\n午后，福尔摩斯把我领进萨克斯·科堡广场。几株被煤烟熏黄的小树围着一方草皮。街对面，威尔逊当铺招牌上的三只金球在风里轻轻碰着。\n\n走到店门前，福尔摩斯举起手杖，往人行道的石板上重重敲了三下。\n\n我当军医时，曾学会在一片枪声里分辨伤员的呻吟。此刻我敢起誓，马车的辚辚声中还夹着第四下，轻得多。\n\n福尔摩斯的杖尖悬在半空。他偏过脸来看我。门里，一双靴子正朝我们走来。",
  "premise": "维多利亚时代的伦敦，星期六。威尔逊受红发会雇用，连续八周每天上午十点到下午两点离开当铺。半薪伙计文森特·斯波尔丁劝他应聘，平日常躲进地窖冲洗照片。今早红发会的办公室突然人去楼空。此刻华生只知道委托人的说法和自己听到的动静。",
  "direction": "用华生第一人称写现场，让读者有机会从邻街商号、伙计膝盖的磨痕、地下声响和时间表自行推理。斯波尔丁其实是约翰·克莱。他和同伙正从当铺地窖挖一条通向银行金库的地道，打算趁周末动手。不要直接交代真相或断定第四声的来源。惊动嫌疑人可能使他们改换计划，取证、布防或跟踪都能改变结局。",
  "characters": "我是约翰·华生医生，退役军医，懂得观察体态、伤痕与声音，愿意质疑也信任朋友。福尔摩斯已有猜想，常用一个精确的问题引我注意细节。威尔逊是红发鳏夫，惦记失去的收入。斯波尔丁面貌年轻斯文，动作敏捷，善于应付盘问。"
}$story$::jsonb, true),
    ('5ac3ee97-3748-45aa-acc7-519cd8ad4c7a', 'holmes', 'en', $story${
  "title": "Sherlock Holmes and the Red-Headed League",
  "genre": "Mystery",
  "blurb": "Holmes struck the pavement three times. I heard four.",
  "choices": [
    "Ask Holmes to strike again while I put an ear to the stone",
    "Plead a pressing need for directions and study the assistant",
    "Walk round the block to see who shares the shop’s back wall"
  ],
  "opening": "The Red-Headed League had dissolved that morning, taking with it Mr Jabez Wilson’s excellent situation at four pounds a week. For all the pawnbroker had told us in Baker Street, I was still at a loss to know who could afford to pay him so handsomely to copy the Encyclopaedia Britannica for four hours a day.\n\nThat afternoon Holmes led me into Saxe-Coburg Square. A few smoke-yellowed trees stood round a patch of grass. Across the way the three gilt balls of Wilson’s sign knocked gently together in the wind.\n\nAt the shop door Holmes raised his walking stick and gave the paving stones three stout blows.\n\nAs an army surgeon I had learnt to pick out the cry of a wounded man through the din of rifle fire. I could have sworn that, beneath the rumble of a passing cab, I heard a fourth stroke, very much fainter.\n\nThe ferrule of Holmes’s stick hung in the air. He turned his eyes on me. A pair of boots was coming towards us on the other side of the door.",
  "premise": "London on a Saturday in the late Victorian era. For eight weeks the League has drawn Wilson away from his shop from ten until two each working day. His assistant Vincent Spaulding works for half wages, urged him to apply and often retires to the cellar to develop photographs. The League’s office was deserted this morning. Watson has only Wilson’s account and his own observations to go on.",
  "direction": "Stay in Watson’s first person. Give the reader a fair chance to reason from the neighbouring businesses, the wear on a man’s knees, sounds below ground and the timetable. Privately, Spaulding is John Clay. He and an accomplice are tunnelling from the cellar towards a bank vault for a weekend robbery. Keep those facts offstage until earned. Leave the fourth sound open to investigation. Alerted suspects may change plans. Evidence, surveillance and a timely warning can all alter the outcome.",
  "characters": "I am Dr John Watson, a former army surgeon with an eye for gait and injury and a good ear. I trust my friend enough to disagree with him. Sherlock Holmes has a working theory and directs my attention with precise questions. Wilson is a red-headed widower grieving the loss of his wages. Spaulding looks young and respectable, moves quickly and handles questions with ease."
}$story$::jsonb, true),
    ('4063d5a7-f19f-42b3-9624-f2fdc05619a7', 'nautilus', 'zh', $story${
  "title": "海底两万里",
  "genre": "海洋科幻",
  "blurb": "尼摩请我去海底森林打猎，却没说要猎的是什么。",
  "choices": [
    "和尼摩约好回返点，随他走进森林深处",
    "请康塞尔与我沿林缘采集标本，分头记下发现",
    "把猎枪放回架上，请尼摩先说出猎物的名字"
  ],
  "opening": "尼摩船长请我上岸打猎。至少，今早我读到他那封措辞周到的请柬时，是这样理解的。我甚至惦记了半日，想着脚下踩一踩干树叶，该是多么悦耳的一件事。\n\n此刻我穿着两只铅底靴，坐在鹦鹉螺号装备舱的长凳上。船长所说的克雷斯波岛森林，竟从太平洋底生长起来。\n\n隔着舷窗，我看得见沙地上细密的波纹。远处一排深色的枝条笔直向上，连最纤细的梢头也不曾垂下。一个博物学家遇到这般景象，哪里还舍得眨眼！\n\n康塞尔替我理好橡胶衣袖。尼摩把一顶铜盔放在我的膝上，又从架上取下一支猎枪。\n\n我这才想起，有一个问题，等铜盔旋紧以后，恐怕就很难问出口了。",
  "premise": "我是巴黎自然史博物馆的阿龙纳斯教授，与助手康塞尔、捕鲸手尼德·兰意外来到鹦鹉螺号。尼摩初次邀我穿潜水服步行到海底森林。装备舱尚未注水，船长可以答话。我向往亲眼考察，也明白自己无法自由离船。",
  "direction": "把我的科学好奇与对自由、同伴及生命的责任放在同一次选择里。让光照、浮力、气瓶存量、潮流和步行距离影响行动。入水后靠约好的手势和触碰交流。允许我改变路线、拒猎、发现新物种或同尼摩谈条件，切勿提前揭穿他的身世。",
  "characters": "我善于观察海洋生物，容易因一项发现而忘了时间。康塞尔精于分类，愿意同行，也能指出我漏看的风险。尼摩熟悉海底和潜水器具，对此行目的有所保留。尼德渴望回到陆地，这次留在船上。我无从听见留船者的私下交谈。"
}$story$::jsonb, true),
    ('71c94d9a-ed02-47a6-bd8a-e638d017c103', 'nautilus', 'en', $story${
  "title": "Twenty Thousand Leagues Under the Sea",
  "genre": "Science fiction",
  "blurb": "Nemo invited me to hunt beneath the sea. Hunt what?",
  "choices": [
    "Agree on a turning point with Nemo and follow him into the forest",
    "Ask Conseil to collect specimens with me along the forest edge",
    "Put the rifle back and ask Nemo to name our quarry"
  ],
  "opening": "Captain Nemo had invited me to go ashore to hunt. At least, that was how I had understood his most courteous note this morning. I had spent half the day anticipating the delightful sound of dry leaves underfoot.\n\nI now sat on a bench in the equipment room of the Nautilus, wearing a pair of lead-soled boots. The forests of Crespo Island, it appeared, grew out of the bed of the Pacific.\n\nThrough the port I could see delicate ripples in the sand. In the distance a row of dark branches rose straight up, without so much as a droop at the finest tip. What naturalist could have spared the time to blink?\n\nConseil straightened the rubber cuff at my wrist. Nemo set a copper helmet on my knees and took a rifle from the rack.\n\nOnly then did it occur to me that I had one question left. Once the helmet was screwed into place, I should find it exceedingly difficult to ask.",
  "premise": "I am Professor Pierre Aronnax of the Paris Museum of Natural History. A mishap brought my assistant Conseil, the harpooner Ned Land and me aboard the Nautilus. Nemo has invited me on my first walk through an undersea forest. The compartment is still dry and we can speak. I long to explore, though I am hardly free to leave the ship.",
  "direction": "Set my scientific curiosity against my obligations to my companions, my freedom and the living things I study. Let light, buoyancy, air reserves, currents and walking distance matter. Underwater we communicate by touch and agreed signals. I may change course, refuse to hunt, discover a species or bargain with Nemo. Keep his past a mystery.",
  "characters": "I am an experienced observer of marine life who can lose track of time over a discovery. Conseil is a gifted classifier and a willing companion who may catch dangers I miss. Nemo knows these waters and his equipment intimately but has said little about his purpose. Ned longs for dry land and stays aboard. I cannot overhear private conversations back on the ship."
}$story$::jsonb, true),
    ('63c68eb5-ab3d-47d2-9e0f-a7087cef9a78', 'red-chamber', 'zh', $story${
  "title": "红楼梦",
  "genre": "世情",
  "blurb": "我只肯讲给落花听的心事，墙那边的人听去了多少？",
  "choices": [
    "把花锄递过月洞门，请那人来帮我封土",
    "改口吟一首俏皮诗，引那人笑出声来",
    "收好花囊，亲自去问昨夜守门的丫头"
  ],
  "opening": "我把一瓣残红从锄背上揭下来，它却贴住我的指尖。若人的心也肯这样摊开来给我瞧，昨夜何苦在怡红院门前，站到鞋尖都沾了露水。\n\n门里明明有人笑。门外的我，连一句回话也讨不来。\n\n今日芒种，姐妹们忙着拿彩线系花枝，送花神归去。我独自带了花锄和绢囊，绕到那座小小的花冢前。新土松软，一锄下去，便有一股清凉的气息扑到脸上。\n\n我原想替这些花说几句话，吟着吟着，竟把自己的委屈也押进了韵里。\n\n隔着花墙，忽然有人抽了一口气。\n\n我停了，那边也静了。只见月洞门边露着一点衣角，被蔷薇的刺勾住，轻轻挣了两下，终究没能挣开。",
  "premise": "我是林黛玉，寄居外祖母家，住在大观园潇湘馆。昨夜我去怡红院吃了闭门羹，又听见里面的笑声，疑心宝玉有意冷落我。今日独自葬花吟诗，察觉墙后有人。此地有通向花径的月洞门，来人一角衣裳被勾住。",
  "direction": "用第一人称写我说出口的话与真正想问的话之间的距离。让门、花囊、衣角和旁人传话成为能查证的线索。墙后是谁，须从可闻可见之处揭晓。容我求证、误会、自解或与人和好，不必走向既定悲剧。",
  "characters": "我心细好强，敏于诗文，最怕连真话也像求人怜惜。宝玉与我亲近，常因不懂我的顾虑而失言。昨夜晴雯在门内赌气，没辨清我的声音，宝玉并未下令拒我。此事我尚不知。紫鹃懂我的脾性，可替我打听，却未亲见门内情形。"
}$story$::jsonb, true),
    ('802e3266-5d1a-4196-bcca-a92862e11401', 'red-chamber', 'en', $story${
  "title": "Dream of the Red Chamber",
  "genre": "Family drama",
  "blurb": "How much of my secret did the listener beyond the wall hear?",
  "choices": [
    "Hold out my hoe and ask the listener to help bury the flowers",
    "Try a comic verse to coax a laugh out of my audience",
    "Take my silk bag and go question last night’s gatekeeper"
  ],
  "opening": "I peeled a bruised petal off the back of my hoe. It clung to my fingertip. If only people would lay their hearts open as readily. I might have been spared standing at Baoyu’s gate last night until the dew soaked the toes of my slippers.\n\nInside, I had heard laughter. Outside, I could scarcely get an answer.\n\nToday was the festival of the Grain in Ear. The girls were tying bright threads to the branches to bid the flower spirits farewell. I slipped away with my little hoe and silk bag to the mound where I buried the fallen blossoms. At the first stroke, a cool breath rose from the loose earth.\n\nI meant to say a few lines on behalf of the flowers. Somewhere along the way, I had rhymed my own grievances into the verse.\n\nSomeone drew a sharp breath on the other side of the garden wall.\n\nI stopped. In the round gateway a corner of cloth caught on a rose thorn, tugged twice and held fast.",
  "premise": "I am Lin Daiyu, living in my maternal grandmother’s household in the Grand View Garden. Last night I was turned away from Baoyu’s courtyard. Hearing laughter within, I suspected a deliberate slight. Today I have come alone to bury flowers. Someone beyond the wall has heard my poem, and a thorn has caught a fold of their clothing.",
  "direction": "Keep a little daylight between what I say and what I long to ask. Let the gate, the silk bag, a torn hem and the words of servants supply evidence. Reveal the listener only through what I can observe. Leave room for inquiry, misunderstanding, reconciliation or a peace of my own. My fate is open.",
  "characters": "I am a proud poet, afraid that honesty will sound like an appeal for pity. Baoyu loves my company but often misses my fears. Qingwen, the maid at the gate, was in a temper last night and failed to recognize my voice. Baoyu gave no order to turn me away. I have yet to learn this. My maid Zijuan knows me well and can make inquiries, though she saw nothing inside the gate."
}$story$::jsonb, true),
    ('6cd99100-6600-4478-92ce-1a6e735cfe13', 'monte-cristo', 'zh', $story${
  "title": "基督山伯爵",
  "genre": "越狱冒险",
  "blurb": "今夜他们要抬走我的老师。我敢躺进他的裹尸袋吗？",
  "choices": [
    "割开袋口，把神甫安顿在我的铺上，带刀躺进袋里",
    "先从气窗听听堡外的动静，弄清他们往哪儿抬人",
    "趁神甫的牢门外无人，试着撬松窥孔上的铁栅"
  ],
  "opening": "石廊里的脚步声终于远了。我从地道里探出头，看见床上搁着一只长长的粗麻布袋。今早我还跪在这里，把最后几滴药送进法里亚神甫的嘴里。\n\n“老师。”\n\n我把手放在麻布上。隔着布，仍摸得出他那只蜷曲的手。正是这只手，曾握着一截烧焦的木头，教我在墙上画出地中海曲折的海岸。\n\n方才狱卒说，十点钟来抬他。\n\n我沿着针脚，一直摸到神甫脚下。只消割开这道缝，把他抱回我的牢房，让他盖着我的毯子面朝墙躺好，这袋里就能容下我了。\n\n等他们走远，我手里有刀，头顶那几铲松土又算得了什么？\n\n一阵浪头撞上堡下的岩石。我忽然想到，我在伊夫堡住了十四年，竟从没见过这里的墓地。",
  "premise": "一八二九年，马赛近海的伊夫堡。水手爱德蒙·唐泰斯在订婚之日蒙冤被捕，未受审便遭囚禁。隔壁的法里亚神甫误将地道挖到他的牢房，成了他的老师与挚友，临终前透露基督山岛上藏有宝藏。神甫刚刚去世。两间牢房之间的暗道尚未暴露，十点钟狱卒便会回来。",
  "direction": "由爱德蒙用第一人称讲述，借水手对绳结、潮汐、风声和重量的判断展开越狱。暗中记住狱方会在袋上系重物，将尸体抛入海中。爱德蒙最初以为会下葬，只有亲耳听见或亲身察觉才能修正判断。守住时间、工具位置与巡逻规律，认真处理他对老师遗体的敬意。允许另寻生路。父亲和梅尔塞苔丝的近况、宝藏与复仇都留待查证或选择。",
  "characters": "我是爱德蒙·唐泰斯，曾是法老号的大副，善泅，熟悉地中海，对订婚当天的事记得分明。法里亚神甫生前教我语言、学问和推理，帮我看出了告密信背后的妒忌与算计。狱卒熟悉牢房的日常情形，却不知道地道的存在。远在马赛的父亲和未婚妻梅尔塞苔丝是我想回去找的人。"
}$story$::jsonb, true),
    ('9a55f93c-e97d-4e40-ac4f-865051a7ac13', 'monte-cristo', 'en', $story${
  "title": "The Count of Monte Cristo",
  "genre": "Adventure",
  "blurb": "They’ll carry my teacher out tonight. Dare I take his place?",
  "choices": [
    "Lay Faria in my bed and slip into the sack with my knife",
    "Listen at the high window for clues to the burial route",
    "Work loose the grille in Faria’s door while his cell is quiet"
  ],
  "opening": "The footsteps died away along the stone passage. I raised my head out of the tunnel. A long sack of coarse canvas lay on the bed where, that very morning, I had knelt to put the last drops of medicine between Abbé Faria’s lips.\n\n“Master.”\n\nI laid my hand on the canvas. Through it I could still feel the curve of his fingers. With a stick of charred wood in that hand he had taught me to trace the winding shores of the Mediterranean on the wall.\n\nThe gaoler had said they would come for him at ten.\n\nI followed the stitches down to the abbé’s feet. If I cut this seam and carried him to my cell, if I laid him under my blanket with his face to the wall, there would be room in the sack for me.\n\nOnce the men had gone, what were a few spadefuls of loose earth to a man with a knife?\n\nA wave broke against the rocks below the fort. It struck me that in fourteen years at the Château d’If I had never seen the burial ground.",
  "premise": "It is 1829 at the Château d’If off Marseille. Edmond Dantès, a sailor arrested at his betrothal feast, has spent fourteen years imprisoned without trial. Abbé Faria tunnelled into his cell by mistake and became his teacher and dearest friend. Before dying he told Edmond of a treasure on the island of Monte Cristo. The passage between their cells is still secret. The gaolers will return at ten.",
  "direction": "Use Edmond’s first person and his sailor’s feeling for knots, tides, wind and weight. Privately the men intend to weight the sack and cast the body into the sea. Edmond expects burial in earth until he hears or feels evidence to the contrary. Track the hour, the tools and the guards’ rounds. Let his reverence for Faria matter. Other routes to freedom are possible. Leave the fate of his loved ones, the treasure and the question of vengeance to discovery and choice.",
  "characters": "I am Edmond Dantès, once first mate of the Pharaon, a strong swimmer who knows these waters and remembers every detail of his betrothal feast. Faria taught me languages and reasoning and helped me discern jealousy and calculation behind the letter that condemned me. The gaolers know our routines but nothing of the tunnel. I long to find my father and my beloved Mercédès in Marseille."
}$story$::jsonb, true),
    ('8b7c69ba-10a0-4f5a-a03e-057d71f477b6', 'pride', 'zh', $story${
  "title": "傲慢与偏见",
  "genre": "爱情喜剧",
  "blurb": "原来我只差几分姿色，便配与达西先生跳舞了。",
  "choices": [
    "走上前，请宾利先生照原意为我们引见",
    "去找夏洛特，把这桩趣闻讲给她听",
    "请简陪我去喝杯热甜酒，听听她对宾利的看法"
  ],
  "opening": "在梅里顿的舞会上，我有幸隔着一张空椅子，听见了一位年入一万镑的绅士对我容貌的公正裁断。\n\n宾利先生刚和简跳完舞，兴冲冲地来劝他的朋友也下场。他指了指我，大约还夸了我两句。可惜琴声太响，我一句也没听清。\n\n到了达西先生答话的时候，琴声倒很体贴地停了。\n\n他朝我看了一眼，说我的模样还过得去，只是要叫他动心，恐怕还差了些。何况别的先生都冷落了我，他又何必来给我长脸呢？\n\n我立刻想好了三种讲法，准能逗得夏洛特大笑。至于我的脸为什么这样热，自然该怪壁炉生得太旺。\n\n我展开扇子，才发现壁炉在大厅的另一头。宾利先生还站在那儿，看样子仍想替我们引见。",
  "premise": "梅里顿初次迎来租下尼日斐庄园的宾利一行。班内特家有五个女儿，朗伯恩的地产将由男性亲属继承。母亲盼着靠婚事安顿她们。简和宾利已相互倾心，却都不知对方心意。伊丽莎白初见达西，听见他拒绝邀舞，尚不知他的为人。",
  "direction": "用伊丽莎白的第一人称写观察和自嘲。让礼数、舞伴、听见半截的谈话和熟人间的转述产生后果。她的机敏既能识人也会助长成见。她可以当场周旋、另结友谊、帮简摸清心意或走自己的路。达西的好感若有变化，须从后续举动中逐渐显露。不要替她预定婚姻。",
  "characters": "我是伊丽莎白·班内特，家里的二女儿，喜欢笑，也颇相信自己的眼光。姐姐简温柔谨慎，宁愿把人往好处想。好友夏洛特·卢卡斯务实，懂得一桩婚事的分量。宾利热心坦率。达西家资丰厚，性情矜持，在生人面前尤其显得傲慢。母亲的好意常常响得全屋都听得见。"
}$story$::jsonb, true),
    ('868ce049-f825-4843-94e3-4ff1ce9c2ea1', 'pride', 'en', $story${
  "title": "Pride and Prejudice",
  "genre": "Romantic comedy",
  "blurb": "I fall just short of being pretty enough for Mr Darcy.",
  "choices": [
    "Step forward and let Mr Bingley introduce us after all",
    "Find Charlotte and give her the benefit of the story",
    "Take Jane for a glass of negus and ask her about Mr Bingley"
  ],
  "opening": "At the Meryton assembly I had the good fortune to hear, over the back of an empty chair, a perfectly impartial estimate of my looks by a gentleman with ten thousand a year.\n\nMr Bingley had just danced with Jane and was urging his friend to take the floor. He pointed me out and, I believe, said something handsome of me. The fiddles were so loud that I lost every word.\n\nFor Mr Darcy’s reply they had the civility to stop.\n\nHe glanced my way. I might pass, he said, but it would take a little more beauty than mine to stir him. Besides, where the other gentlemen had shown so little interest, why should he pay me the compliment?\n\nI thought at once of three ways of telling the story, any one of which would make Charlotte laugh. As for the heat in my cheeks, the fire had plainly been built up too high.\n\nI opened my fan and discovered the fireplace at the far end of the room. Mr Bingley was still there, apparently unwilling to give up his introduction.",
  "premise": "Mr Bingley, the new tenant of Netherfield, has brought his party to the Meryton assembly. There are five Bennet daughters and Longbourn is entailed on a male relative. Their mother sees marriage as their best provision. Jane and Bingley are attracted to one another, though neither knows how the other feels. This is Elizabeth’s first glimpse of Darcy beyond local gossip.",
  "direction": "Write in Elizabeth’s first person with a keen eye and a capacity for laughing at herself. Give social consequences to introductions, the choice of a partner, half-heard remarks and the way a story travels. Her wit can sharpen a judgement or harden a prejudice. Let her challenge Darcy, make other friends, help Jane or pursue her own interests. Reveal any shift in Darcy’s affections through conduct over time. Leave the question of marriage open.",
  "characters": "I am Elizabeth Bennet, the second daughter, fond of a joke and rather pleased with my discernment. My elder sister Jane is reserved and generous in her judgements. My friend Charlotte Lucas knows the practical value of a good match. Bingley is open and eager to please. Darcy is rich, guarded and particularly proud in a room of strangers. Mama’s good intentions often carry across a crowded room."
}$story$::jsonb, true),
    ('57576576-2648-4a70-b76a-ce1076f98b48', 'three-kingdoms', 'zh', $story${
  "title": "三国演义",
  "genre": "历史谋略",
  "blurb": "刘备第三次在阶下等我。这一觉醒来，我该许他什么？",
  "choices": [
    "披衣迎客，请他先说一场自己打败的仗",
    "再卧片刻，听听院中那位急性子的动静",
    "邀他沿田埂走一遭，看看新来的流民"
  ],
  "opening": "草庐背阴处还积着一点残雪，向阳的麦田却已经青了。早起我去看过新修的水渠，回来把草鞋一蹬，便在榻上合了眼。\n\n篱门响时，书童正在廊下扫泥。\n\n“刘豫州？您来了两趟都没见着，今日倒巧，先生只是在午睡。”\n\n扫帚搁下了。一个略带沙哑的声音拦住他，说让先生睡罢。\n\n我原还有三分睡意，这一下倒全醒了。昨夜摊在案上的荆、益两州图，想来还压着半只茶盏。若此刻起身，少不得要谈起那图上的山川城郭。\n\n窗外又传来一声压得极低的埋怨，随即有人把那人劝远了。\n\n我没有睁眼。檐上一滴雪水落下来，隔了好一会儿，又是一滴。阶下那双靴子始终没挪地方。",
  "premise": "我是诸葛亮，隐居隆中。早春，驻新野的刘备第三次来访，我在草庐假寐。北方曹操势盛，江东已有孙权，荆州与益州各有其主。我有一番筹画，却还没决定要不要把余生交给这个人。",
  "direction": "从眼前一件小事试出刘备的取舍，让我也为投靠、相助而不出山或另献一策付出代价。兵粮、道路、乡亲的安危和借居荆州的人情都可入局。以早春的村舍声息衬托机锋，别让未来的战事替我证明判断。",
  "characters": "我字孔明，熟读地理时局，也亲自耕田。刘备字玄德，寄身刘表麾下，需要立足之地，年长而礼贤。关羽谨慎护兄，张飞性急，二人随行。我方才闭着眼，尚不能确定院中是谁出声。书童知道来客的行止，不懂军机。"
}$story$::jsonb, true),
    ('66defa38-13f7-4710-a389-2060f73841ab', 'three-kingdoms', 'en', $story${
  "title": "Romance of the Three Kingdoms",
  "genre": "Historical strategy",
  "blurb": "Liu Bei waits a third time. What will I promise when I wake?",
  "choices": [
    "Greet Liu Bei and ask him to describe a battle he lost",
    "Keep still and listen for the impatient visitor outside",
    "Walk him past the fields where the refugees have settled"
  ],
  "opening": "A little snow lingered in the shade of my cottage. Across the lane, the wheat was already green. I had spent the morning inspecting a new irrigation ditch. Back home, I kicked off my straw sandals and stretched out on the couch.\n\nThe gate creaked. My boy was sweeping mud from the porch.\n\n“Lord Liu! You missed the master twice, but today you’re in luck. He’s only taking a nap.”\n\nThe broom went down. A slightly hoarse voice told the boy to let me sleep.\n\nThat woke me thoroughly. I had left a map of Jing and Yi provinces on my desk last night, one corner held down by a half-empty cup. If I rose now, we would soon be talking about the rivers and cities on that map.\n\nSomebody muttered a complaint outside. A second voice coaxed him away.\n\nI kept my eyes shut. A drop of meltwater fell from the eaves. A long while later, another fell. The boots at the foot of my steps had yet to move.",
  "premise": "I am Zhuge Liang, living in seclusion at Longzhong. It is early spring. Liu Bei has come from Xinye for a third visit, and I am pretending to sleep. Cao Cao dominates the north, Sun Quan holds the southeast, and Jing and Yi have rulers of their own. I have a plan but have yet to decide whether to give this man my life’s work.",
  "direction": "Let a small encounter reveal what Liu Bei will sacrifice. Make it costly for me to join him, advise from home or propose a different strategy. Weigh food, roads, refugees and the obligations of a guest in Jing province. Set the verbal sparring against ordinary village life. I cannot know the outcome of future campaigns.",
  "characters": "I am also called Kongming, a student of geography and politics who farms his own land. Liu Bei, courtesy name Xuande, depends on Governor Liu Biao and needs a secure base. His sworn brothers, watchful Guan Yu and impatient Zhang Fei, have come with him. With my eyes shut I cannot yet identify the man who complained. My boy knows the visitors’ movements but little of military affairs."
}$story$::jsonb, true),
    ('9e1334e3-07cc-4248-a3fc-41e22f0a78a3', 'frankenstein', 'zh', $story${
  "title": "弗兰肯斯坦",
  "genre": "哥特小说",
  "blurb": "我给了他第一口呼吸，却害怕他握住我的手。",
  "choices": [
    "留下来，握着他的手教他说出我的名字",
    "隔着门向他招手，引他离开满是利器的阁楼",
    "去请我的教授瓦尔德曼来，向他坦白今晚的实验"
  ],
  "opening": "十一月的雨水从因戈尔施塔特这间阁楼的窗缝里渗进来。凌晨一点，我把最后一件器械移开，弯下腰，去听那副宽阔胸膛里的动静。衣袖蹭着床单，窸窣不止。我把袖口卷到了肘上。\n\n那只浑黄的眼睛睁开了。\n\n两年来，我为这副躯体费尽了心血。我记得自己曾花整整一个下午挑选一排牙齿。此刻，那些洁白齐整的牙齿随着第一口气轻轻磕响，我竟恨不得拿床单把它们遮起来。\n\n他喘得厉害。一只手在床上摸索，碰到我的手指，便握住了。力道很轻。我弟弟威廉刚出世的时候，也曾这样握过我。\n\n烛芯在一小汪蜡油里渐渐弯下腰去。我的另一只手已经摸到了身后的门闩。只要往上一抬，我就可以走了。",
  "premise": "日内瓦来的学生维克多在因戈尔施塔特秘密钻研生命的起源，疏远了亲友。他从解剖室和墓地搜集材料，造出一个身材异常高大的人。今夜他第一次获得生命。维克多独自守着这项成果，既渴望承认自己的成功，又恐惧眼前的生命和世人的审判。",
  "direction": "由维克多第一人称感知当夜，保留他对科学荣誉的渴望和对责任的动摇。造物此刻还没有语言，只能在冷、光、饥饿、疼痛和触碰中学习。让照料、遗弃或求助改变他的成长及双方的信任。旁人只能从所见所闻判断。保留生命奥秘，勿引入电影中的助手、雷击装置或预定的复仇。",
  "characters": "我是维克多·弗兰肯斯坦，曾深信自己会受到新生命的爱戴，眼下连看他一眼都得鼓起勇气。无名的造物力气远胜常人，却像初生儿一样没有经验。瓦尔德曼教授曾鼓励我研习化学，对这间阁楼里的工作毫不知情。伊丽莎白和年幼的威廉远在日内瓦，是我久未回信的家人。"
}$story$::jsonb, true),
    ('b2616c93-aff3-48c0-a4d1-9b98eb3465c8', 'frankenstein', 'en', $story${
  "title": "Frankenstein",
  "genre": "Gothic fiction",
  "blurb": "I gave him breath. Now I dread the touch of his hand.",
  "choices": [
    "Stay and teach him the sound of my name as I hold his hand",
    "Beckon from the doorway to draw him away from the blades",
    "Fetch Professor Waldman and confess what I have done"
  ],
  "opening": "November rain was working its way through the casement of my attic in Ingolstadt. At one in the morning I put aside the last of my instruments and bent to listen for a sound within that great chest. My sleeve kept whispering against the sheet. I rolled it to the elbow.\n\nOne dull yellow eye opened.\n\nFor two years I had lavished such care upon this body. I remembered spending an entire afternoon on the choice of a set of teeth. Now, as those fine white teeth clicked together on the first intake of breath, I longed to draw the sheet over them.\n\nHe laboured for air. One hand went searching across the bed, found my fingers and closed upon them. The pressure was slight. My little brother William had held me in just that fashion on the day of his birth.\n\nThe wick was bending slowly into a pool of wax. My other hand had already found the latch of the door behind me. I had only to lift it and I could go.",
  "premise": "A student from Geneva, Victor has cut himself off from his family to pursue the origin of life in Ingolstadt. He has assembled a man of extraordinary stature from materials gathered in dissecting rooms and burial grounds. Tonight the man has come to life. Victor alone knows of the achievement. His longing for recognition is at war with his horror and his fear of discovery.",
  "direction": "Stay with Victor in the first person on this November night. Let his ambition and uncertain sense of duty colour what he sees. The creature has no language yet. Cold, light, hunger, pain and touch are his first lessons. Care, abandonment or an appeal for help can each shape his development and his trust. Outsiders know only what reaches them. Leave the secret of life obscure. Avoid cinematic machinery, laboratory assistants and a predetermined course of revenge.",
  "characters": "I am Victor Frankenstein. I once imagined a new race would adore me and can scarcely bear to look upon its first member. The unnamed creature has tremendous strength and a newborn’s inexperience. Professor Waldman encouraged my study of chemistry and knows nothing of this attic work. Elizabeth and little William are among the family in Geneva whose letters I have neglected."
}$story$::jsonb, true),
    ('b5f5f506-50c8-4255-9724-764ffc8d11f8', 'treasure', 'zh', $story${
  "title": "金银岛",
  "genre": "海盗冒险",
  "blurb": "我还没拆开船长的油布包，盲人的手杖又响了。",
  "choices": [
    "带母亲从后门溜下海滩，沿潮沟去村里求救",
    "趁楼下还没人，挑开油布包的线脚看个究竟",
    "把钱箱留在灯下，引他们上楼，我和母亲藏进地窖"
  ],
  "opening": "母亲还在数钱。我一辈子也没见过她的手抖得这么厉害，可每逢数到一枚不认识的外国钱币，她还要把它搁回去，从头算起。她说船长欠我们多少房钱，我们就拿多少，多一个子儿也不成。\n\n我跪在她身边，扒开海员箱底的两件旧短褂，摸到一个四角缝得密密的油布包。里头有硬纸折起来的棱。我把它塞进上衣，正好贴在心口。\n\n楼下酒厅里，死去的船长还躺在原地。过了他那双大靴子，再走几步，便是本葆海军上将客栈的大门。\n\n笃，笃，笃。\n\n那根手杖又在冻硬的路面上敲起来了。我手腕上还留着盲人掐出的青印。接着，海湾那头传来一声短哨，门外竟有好几双脚同时收住了步子。",
  "premise": "我是客栈少东家吉姆·霍金斯。父亲新丧，房客比尔·彭斯船长接到盲人送来的黑券后也死了。村里人不肯陪我们回来取欠款。油布包内有账册和一幅标着宝藏位置的海岛地图，我尚未拆封，连这伙人要找什么都不确知。",
  "direction": "以少年吉姆当时的见闻叙述，先处理母亲、退路和油布包的取舍。用灯火、潮水、门闩和脚步让危险有方位与时间。给读者机会藏匿、交涉、寻求援手或另选航路。地图要经过辨读才有用，别替我预知谁会叛变。",
  "characters": "我熟悉客栈、海湾与小路，见过船长的恐惧，却没出过远海。母亲坚持只收欠款，危急中也会自己拿主意。盲人皮尤靠声音辨位，能号令同伙，我起初只认得他的嗓音和手杖。利弗西医生住在内陆，值得信任，尚未见过包里的东西。"
}$story$::jsonb, true),
    ('03bfc62d-55a6-4546-bdf2-9ac982c15594', 'treasure', 'en', $story${
  "title": "Treasure Island",
  "genre": "Pirate adventure",
  "blurb": "I hear the blind man’s stick again. The packet is still sealed.",
  "choices": [
    "Take Mother down to the beach and follow the tide channel to safety",
    "Rip a seam in the oilskin while we still have the room to ourselves",
    "Leave the chest in the lamplight as bait and hide in the cellar"
  ],
  "opening": "Mother was still counting. I had never seen her hands shake so, yet every time she came to a foreign coin she couldn’t reckon, back it went and she began again. The captain owed us for his lodging, she said, and we would take what he owed us down to the penny.\n\nKneeling beside her, I pushed aside two old jackets at the bottom of the sea chest. Beneath them lay a packet sewn tight in oilskin. Through it I could feel the ridges of stiff folded paper. I slipped it inside my coat, right against my heart.\n\nDown in the parlour the captain lay dead. A few steps past his great boots would take us to the front door of the Admiral Benbow.\n\nTap. Tap. Tap.\n\nThere was that stick again on the frozen road. My wrist still bore the bruises of the blind man’s fingers. A short whistle came from the bay, and outside our door several pairs of feet stopped at once.",
  "premise": "I am Jim Hawkins. My father has just died. Our lodger, Billy Bones, died too, after a blind visitor brought him the black spot. Nobody in the village would come back with Mother and me to collect our debt. The oilskin holds an account book and a treasure map. I have yet to open it or discover what the men outside are after.",
  "direction": "Stay with the boy’s immediate perceptions. Make me weigh Mother’s safety against the packet and our means of escape. Use lamplight, tides, bolts and footsteps to give danger a position and a pace. Allow hiding, bargaining, finding allies or taking a different course to sea. The chart takes work to decipher. I cannot foresee a mutiny.",
  "characters": "I know the inn, its paths and the bay, but have never sailed far. Mother is scrupulously honest and capable of making her own decisions in a crisis. Blind Pew locates people by sound and commands a band of men. At first I know him by his voice and stick. I trust Dr Livesey, who lives inland and has never seen the packet’s contents."
}$story$::jsonb, true);

-- Seed data must not trigger a chapter announcement for each language.
UPDATE public.outreach_event SET processed = true
WHERE kind = 'chapter' AND xmin = pg_current_xact_id()::xid
  AND target_id IN ('wukong', 'alice', 'holmes', 'nautilus', 'red-chamber', 'monte-cristo', 'pride', 'three-kingdoms', 'frankenstein', 'treasure');

COMMIT;
