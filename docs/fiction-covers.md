# AI 续写故事插画

The public files below are build inputs. Run `node scripts/prepare-fiction-covers.mjs` after replacing a cover and commit `fiction/covers.json`. The build regenerates it, then the release job publishes the files under their SHA-256 paths on `cdn.leafread.ai`.
使用内置 image_gen 生成的原创插画。下列文件用于书城与故事详情。

## public/fiction/rain.jpg

Create a beautiful original landscape 3:2 full bleed literary novel cover illustration for a high-end reading app, without any type or text, no borders, no watermark. Hand painted gouache, sophisticated shapes with graphic light and shadow, textured ink and subtle paper grain, an iconic composition that reads even at thumbnail size. Main focus in middle-right third, image rich edge to edge, lower left kept calmer with deeper tones for interface overlay. NOT a book mockup. A young adult woman in a mustard-yellow raincoat holding an old crimson corded telephone receiver to her ear, seen in dramatic profile from behind at right, face partly hidden, surrounded by tall rain-streaked glass phone booth at night. Behind her an older apartment block across a flooded dark teal street, one window aglow orange, shimmering reflected streetlights. Atmospheric East Asian noir mystery. Focus on human silhouette and phone.

## public/fiction/tide.jpg

Create a beautiful original landscape 3:2 full bleed literary novel cover illustration for a high-end reading app, without any type or text, no borders, no watermark. Hand painted gouache, sophisticated shapes with graphic light and shadow, textured ink and subtle paper grain, an iconic composition that reads even at thumbnail size. Main focus in middle-right third, image rich edge to edge, lower left kept calmer with deeper tones for interface overlay. NOT a book mockup. A solitary green-painted post boat with cream sails and an adult postal worker carrying a coral-red mail bag arrives at the foot of a towering sea lighthouse on a small green island surrounded by translucent turquoise sea and swirling white foam. Sunlit warm apricot sky with clouds and paper letters magically flying like gulls. Whimsical, breezy, luminous magical realism.

## public/fiction/orbit.jpg

Create a beautiful original landscape 3:2 full bleed literary novel cover illustration for a high-end reading app, without any type or text, no borders, no watermark. Hand painted gouache, sophisticated shapes with graphic light and shadow, textured ink and subtle paper grain, an iconic composition that reads even at thumbnail size. Main focus in middle-right third, image rich edge to edge, lower left kept calmer with deeper tones for interface overlay. NOT a book mockup. Lone adult astronaut in ivory and burnt-orange suit on a windswept russet alien mountain ridge at right. She gazes across a deep indigo chasm toward a huge pale lavender ringed planet and a slender metallic radio telescope on a nearby ledge. Small shooting stars. Emotional, cinematic, nostalgic science fiction. Rich ultramarine, apricot sunset, radiant violet.

## 公版文学故事

首页首批十个故事的插画均由内置 imagegen 生成，每张为独立的 3:2 横向场景。开局与选项根据原著重新创作，中英文版本共用一张画。剧情允许在读者第一次选择后偏离原著。

| 文件 | 角色与场景 |
| --- | --- |
| wukong.jpg | 《西游记》孙悟空在蟠桃园得知自己没被邀请 |
| alice.jpg | 《爱丽丝梦游仙境》爱丽丝遇到拿着怀表的白兔 |
| holmes.jpg | 《红发会》华生看福尔摩斯探查当铺前的地面 |
| nautilus.jpg | 《海底两万里》阿龙纳斯和尼摩在海底森林 |
| red-chamber.jpg | 《红楼梦》林黛玉在园中葬花 |
| monte-cristo.jpg | 《基督山伯爵》爱德蒙在牢中准备脱身 |
| pride.jpg | 《傲慢与偏见》伊丽莎白在舞会上听见达西的评价 |
| three-kingdoms.jpg | 《三国演义》诸葛亮在草庐听到第三次来访的刘备 |
| frankenstein.jpg | 《弗兰肯斯坦》维克多看到造物第一次睁眼 |
| treasure.jpg | 《金银岛》吉姆在客栈里拿到油布包 |

后续可在 `/admin/stories` 上传横向 JPEG、编辑两个语言版本、调整位置和上下架。封面按内容哈希上传，`Story.cover` 保存对象路径。前三部上架作品进入轮播，双列区先展示其余作品，再列出这三部。已下架作品不会显示在推荐中，仍可通过个人存档阅读。`Story.deleted_at` 有值时，作品和关联的存档都不对读者展示，底层数据保留。
