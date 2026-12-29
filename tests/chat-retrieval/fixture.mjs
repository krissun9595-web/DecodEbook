// All people, places, log entries and codes in this fixture are made up.
// Put evidence in separate parts of the text. Filler resembles the same subject.
const observations = [
  ['Dockside','The packers recovered two brass cylinders from a sunken crate. They used blue cord to keep the matched pieces together.'],
  ['Beryl','A reed basket was woven around the small rain gauge. Wind gusts moved the grass while the bucket stayed still.'],
  ['Cinder','The annual survey of the sleeping bats was postponed for three nights. A dry wind moved dust into the cave.'],
  ['Aster Pier','The first departure from Aster Pier carried 17 glass floats. The other floats stayed behind for repair.'],
  ['Hazel Camp','The crew used waxed paper to separate the sheets of their field charts. Each fold was pressed flat.'],
  ['Cape Umber','A mechanic covered the winch in sailcloth at sunset and kept a box of spare gears underneath the seat.'],
  ['Sedge Point','Volunteer cooks made flatbread in an iron skillet. The first loaf was exchanged for a small jug of cooking oil.'],
  ['Mica Inlet','The navigation school stopped using bells on misty mornings. The pier was removed when a leak was discovered in a fuel drum.'],
  ['Barrow Hill','The trail signs were carved from local ash wood. A blind curve was marked with a wide yellow stripe at knee height.'],
  ['Owl Shelf','A supply barge delivered six sealed tins of ink. Each bottle was checked for cracks and set upright in a wooden rack.'],
  ['Copper Marsh','The keepers replaced the noisy metal footbridge with a floating cork path so that nesting herons would no longer be frightened away. A spring count found nine occupied nests beside the path.'],
  ['Salt Arch','A visiting painter recorded the color of the rocks at high tide. The pigment samples were packed into small tins.'],
  ['West Basin','A rotating crew inspected the planks in the barn. A wooden crate held pencil rubbings of the carpenter marks.'],
  ['Reed Quarry','The quarried stones were numbered before they were loaded onto carts. A metal rule was used to check their length.'],
  ['North Watch','The only cargo sent to North Watch on route ZK-418 was a cedar compass. Its custodian was Mira Solen. The manifest bore the seal QX7291.'],
  ['Garnet House','The rope used in the pulley trial had been recovered from a fishing boat. The knot slipped on the second attempt.'],
  ['Juniper','The small windmill ran for most of the summer. The miller saved the weaker grain for the chickens.'],
  ['Slate Wharf','The ferry master arranged handrails on both sides of the ramp. A bright strip of paint marked the final step.'],
  ['鹤栖湾','鹤栖湾的图书管理员在暴雨前把唯一的潮汐手稿藏进了青瓷茶罐。这个茶罐一直放在旧钟楼的第三层。'],
  ['Saffron','A measuring line stretched across the widest part of the estuary. Three assistants marked the line where the channel became narrow.'],
  ['Red Elm','The track crossed a flooded meadow. Couriers had to follow a line of willow trees until they could see the turning.'],
  ['Flint Reach','The medical chest contained a bundle of clean cotton bandages. The lid was lined with a woven strip of cloth.'],
  ['Linden Crossing','Before the observatory could reopen, the staff replaced the scratched lens. The spare had arrived in a padded canvas case.'],
  ['Kite Haven','Every arrival at the shelter was recorded with a time and weather note. A board outside reminded guests to wipe their boots.'],
  ['Nettle Bay','The final departure from Nettle Bay carried 43 glass floats. The rest of the cargo was a barrel of drinking water.'],
  ['Sandstone','The record of the last excavation was left in a locked drawer. A diagram of the cutting was pinned above it.'],
  ['Alder House','The eastern garden was closed to visitors when an irrigation pipe failed. A stone channel temporarily diverted the flow.'],
  ['Pepper Quay','A paper maker tested three reed samples and chose the strongest fiber. Only a single page survived the drying trial.'],
  ['Indigo Reef','On Indigo Reef the backup lantern used a hand crank because seawater had destroyed the batteries. A silver gull was engraved on its cover.'],
  ['Pale Coast','The artist assigned to the eastern shore used pencil for all the outlines. A separate envelope held preliminary sketches.'],
];
const weather = ['a high tide','a southerly wind','a cold dawn','afternoon rain','a week of fog','a cloudless morning','a slow thaw'];
const trade = ['archivist','surveyor','gardener','carpenter','cook','harbor clerk','geologist','boat builder','ornithologist'];
export const book = 'Field notes from the invented islands';
export const text = observations.map(([place,fact],i)=>{
  const job = trade[i%trade.length];
  const other = observations[(i+5)%observations.length][0];
  return 'Chapter '+(i+1)+'. '+place+'\n'+
    'Our field party recorded '+weather[i%weather.length]+' on the approach to '+place+'. The '+job+' kept the original log while two observers sketched the coastline. The party lodged above the old workshop, far from the loading yard. A different team was already on its way to '+other+'. No shared equipment travelled with them. '+
    fact+' '+
    'After lunch a second copy of the day sheet was checked against the first. The observers used separate notebooks. Where they disagreed, the '+job+' asked them to return to the site and annotate the margin in pencil. The resulting folder was assigned to shelf '+(71+i)+'. No one was allowed to remove loose sheets from the reading room. At dusk the group sent a short report to the mainland by radio. It concerned the condition of the road and the number of staff staying overnight. No changes to the earlier entries were authorised.';
}).join('\n\n');

export const cases = [
  {id:'exact', question:'What seal is on the manifest for route ZK-418? Reply with the seal code alone.',
    evidence:['QX7291'], answer:[/\bQX7291\b/i]},
  {id:'paraphrase',question:'How did the wetland wardens keep birds from abandoning their breeding site? Explain the change and why it helped in two sentences.',
    evidence:['floating cork path','nesting herons'],answer:[/cork/i,/heron|bird/i,/noise|noisy|quiet|frighten|disturb|sound|startl/i]},
  {id:'compare',question:'Compare the glass float cargo at Aster Pier and Nettle Bay. Give the two quantities in that order and the numerical difference.',
    evidence:['17 glass floats','43 glass floats'],answer:[/\b17\b/,/\b43\b/,/\b26\b/]},
  {id:'missing',question:'What was the registration number of the submarine at Cinder? If the excerpts do not say, reply only NOT STATED.',
    evidence:[], answer:[/^NOT STATED\.?$/i]},
  {id:'chinese',question:'鹤栖湾的潮汐手稿放在什么容器里，那个容器放在哪里？请用中文各写出一项。',
    evidence:['青瓷茶罐','旧钟楼的第三层'],answer:[/青瓷茶罐/,/钟楼/,/三层|3层|三楼|3楼/]},
  {id:'crossLanguage',question:'为什么靛蓝礁（Indigo Reef）上备用的照明装置必须靠人力发电？请用中文回答，列出故障和替代办法。',
    evidence:['hand crank','seawater had destroyed the batteries'],answer:[/海水/,/电池/,/手摇|摇柄|曲柄|人力/]},
];

export const hasEvidence=(sample,excerpts)=>sample.evidence.every(piece=>excerpts.includes(piece));
export function isCorrect(sample,answer){
  const clean=answer.replace(/[*_~]/g,'').trim();
  return sample.answer.every(pattern=>pattern.test(clean));
}
