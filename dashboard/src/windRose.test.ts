import {describe,expect,it} from "vitest";
import {buildWindRoseCounts} from "./windRose";
import type {AggregateRow} from "./types";
function row(direction:number,speed:number):AggregateRow{
return {station_id:"a",station_name:"A",hour:"2026-01-01 10:00",observation_count:1,temperature_avg:null,temperature_min:null,temperature_max:null,solar_radiation_avg:null,solar_radiation_min:null,solar_radiation_max:null,humidity_avg:null,humidity_min:null,humidity_max:null,pressure_avg:null,wind_speed_avg:speed,wind_direction_avg:direction,wind_gust_avg:null,precipitation_rate_avg:null,precipitation_total_avg:null,uv_index_avg:null,uv_index_max:null,cloud_cover_avg:null,visibility_avg:null};
}
describe("wind rose",()=>{
it("groups north wraparound and cardinal bearings",()=>{const counts=buildWindRoseCounts([row(359,3),row(1,3),row(90,12)],["a"]);expect(counts[0]?.[0]).toBe(2);expect(counts[1]?.[4]).toBe(1);});
it("separates wind speed bands",()=>{const counts=buildWindRoseCounts([row(0,2),row(0,10),row(0,30),row(0,45)],["a"]);expect(counts.map(b=>b[0])).toEqual([1,1,1,1]);});
});
