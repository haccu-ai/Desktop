import { fitFirstRunSize, centerFirstRunPosition } from "./display-bounds.mjs";
const [width,height,x,y,w,h] = process.argv.slice(2).map(Number);
const area = {x,y,width:w,height:h};
const size = fitFirstRunSize({width,height},area);
const position = centerFirstRunPosition(size,area);
console.log(size.width,size.height,position.x,position.y);
