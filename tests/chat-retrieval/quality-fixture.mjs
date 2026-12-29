import {cases} from './fixture.mjs';
// Keep the original six cases comparable. The follow-up context contains no
// answer hints and has to travel through the same retrievalTopic path.
export const questions=[...cases,
  {id:'enFollow', prior:'Tell me about the lantern on Indigo Reef.',
    question:'What damaged its original power supply and what did they use instead?',
    evidence:['hand crank','seawater had destroyed the batteries'],
    answer:[/sea ?water|salt ?water|ocean water/i,/batter/i,/crank/i]},
  {id:'zhAcross',question:'比较阿斯特码头（Aster Pier）和荨麻湾（Nettle Bay）各自装运的玻璃浮球数量。按此顺序列出数量，再给出差值。请用阿拉伯数字。',
    evidence:['17 glass floats','43 glass floats'],answer:[/\b17\b/,/\b43\b/,/\b26\b/]},
  {id:'zhFollow',prior:'请讲讲鹤栖湾的潮汐手稿。',
    question:'它原来放在什么容器里？具体藏在哪座建筑的哪一层？请用中文简答。',
    evidence:['青瓷茶罐','旧钟楼的第三层'],answer:[/青瓷茶罐/,/钟楼/,/三层|3层|三楼|3楼/]},
];
export const topicFor=(q,topic)=>topic(q.question,q.prior?[q.prior]:[]);
