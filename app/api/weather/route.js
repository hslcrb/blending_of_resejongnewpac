import {getWeather} from '../../../functions/api/weather.js';

export const dynamic='force-dynamic';
export const runtime='nodejs';
let cached=null,expires=0;
const localCache={
    async match(){return Date.now()<expires&&cached?cached.clone():undefined;},
    async put(key,response){cached=response.clone();expires=Date.now()+600000;},
};
export async function GET(request){
    return getWeather(request,{cache:globalThis.caches?.default||localCache,waitUntil:promise=>{void promise;}});
}
