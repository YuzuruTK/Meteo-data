import { useMemo } from "react";
import EChart from "./EChart";
import { translateValue, useI18n } from "./i18n";
import { buildWindRoseCounts, WIND_DIRECTIONS, WIND_SPEED_BANDS } from "./windRose";
import { sourceLabel } from "./source";
import type { AggregateRow, ForecastResponse, Station } from "./types";
interface Props { rows: AggregateRow[]; stations: Station[]; forecast: ForecastResponse | null; granularity: "5m" | "1h"; loading: boolean; }
const COLORS=["#2563eb","#16a34a","#d97706","#9333ea","#0891b2","#dc2626"];
function num(value:unknown):number|null{return typeof value==="number"&&Number.isFinite(value)?Math.round(value*100)/100:null;}
function displayTime(value:string):string{
  const normalized=value.includes("T")?value:value.replace(" ","T");
  const date=new Date(normalized.length===16?`${normalized}:00Z`:normalized);
  return Number.isNaN(date.getTime())?value:date.toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});
}
function forecastHour(value:string):string{
  const date=new Date(value);
  return `${date.toISOString().slice(0,10)} ${date.toISOString().slice(11,13)}:00`;
}
function baseOption(times:string[],unit:string,series:Record<string,unknown>[]):Record<string,unknown>{
  return {
    animation:false,aria:{enabled:true},tooltip:{trigger:"axis",axisPointer:{type:"cross"},formatter:(params:unknown)=>{const items=Array.isArray(params)?params as Array<Record<string,unknown>>:[];if(!items.length)return "";const heading=displayTime(String(items[0]?.axisValue??""));const lines=items.filter(item=>item.value!==null&&item.value!==undefined).map(item=>{const data=item.data as {interpolated?:boolean}|undefined;return String(item.marker??"")+String(item.seriesName??"")+": "+String(item.value)+(data?.interpolated?" (interpolated)":"");});return [heading,...lines].join("<br/>");}},
    toolbox:{right:12,top:2,feature:{dataZoom:{yAxisIndex:"none"},restore:{}}},
    legend:{show:false},
    grid:{left:58,right:22,top:48,bottom:76,containLabel:true},
    xAxis:{type:"category",boundaryGap:false,data:times,axisLabel:{hideOverlap:true,fontSize:10,formatter:(value:string)=>displayTime(value)}},
    yAxis:{type:"value",name:unit,scale:true},
    dataZoom:[{type:"inside",xAxisIndex:0,filterMode:"none"},{type:"slider",xAxisIndex:0,height:18,bottom:16}],
    series,
  };
}
export default function WeatherCharts({rows,stations,forecast,granularity,loading}:Props){
  const {locale}=useI18n();
  const forecastLabel=translateValue("Open-Meteo forecast",locale);
  const prepared=useMemo(()=>{
    const ordered=[...rows].sort((a,b)=>a.hour.localeCompare(b.hour));
    const latest=ordered.length?ordered[ordered.length-1]!.hour:"";
    const timeSet=new Set(ordered.map(row=>row.hour));
    const forecastMap=new Map<string,ForecastResponse["hourly"][number]>();
    for(const item of forecast?.hourly??[]){
      const key=forecastHour(item.time);
      if(!latest||key>latest){forecastMap.set(key,item);timeSet.add(key);}
    }
    const byStation=new Map<string,Map<string,AggregateRow>>();
    for(const row of ordered){
      const map=byStation.get(row.station_id)??new Map<string,AggregateRow>();
      map.set(row.hour,row);byStation.set(row.station_id,map);
    }
    // Insert empty time buckets between observations so a total outage is also a visible break.
    if(ordered.length>1){
      const first=ordered[0]!.hour;
      const parseUtc=(value:string)=>{
        const normalized=value.includes("T")?value:value.replace(" ","T");
        const iso=normalized.length===16?`${normalized}:00Z`:/[zZ]|[+-]\\d{2}:?\\d{2}$/.test(normalized)?normalized:`${normalized}Z`;
        return new Date(iso).getTime();
      };
      const start=parseUtc(first),end=parseUtc(latest);
      const step=granularity==="5m"?5*60_000:60*60_000;
      if(Number.isFinite(start)&&Number.isFinite(end)&&end>=start){
        for(let timestamp=start;timestamp<=end;timestamp+=step){
          const date=new Date(timestamp);
          timeSet.add(date.toISOString().slice(0,16).replace("T"," "));
        }
      }
    }
    return {times:Array.from(timeSet).sort(),byStation,forecastMap};
  },[rows,forecast,granularity]);
  const {times,byStation,forecastMap}=prepared;
  // One color assignment is shared by every chart and by the station legend.
  const stationColors=useMemo(
    ()=>new Map(stations.map((station,index)=>[station.id,COLORS[index%COLORS.length]])),
    [stations],
  );
  const colorFor=(station:Station)=>stationColors.get(station.id)??COLORS[0];
  const makeSeries=(key:keyof AggregateRow,kind:"line"|"area"|"bar"="line")=>stations.map(station=>{
    const color=colorFor(station);
    return {
      name:station.name,type:kind==="bar"?"bar":"line",
      data:times.map(time=>{const row=byStation.get(station.id)?.get(time);const value=num(row?.[key]);return value===null?null:{value,interpolated:row?.is_interpolated===true};}),
      smooth:kind!=="bar",showSymbol:false,connectNulls:false,
      barMaxWidth:kind==="bar"?18:undefined,
      itemStyle:{color},lineStyle:{width:2,color},
      areaStyle:kind==="area"?{color,opacity:0.14}:undefined,
    } as Record<string,unknown>;
  });
  const makeOption=(key:keyof AggregateRow,unit:string,kind:"line"|"area"|"bar"="line",forecastKey?:string)=>{
    const series=makeSeries(key,kind);
    if(forecastKey){
      const values=times.map(time=>{
        const item=forecastMap.get(time);if(!item)return null;
        switch(forecastKey){
          case "temperature":return num(item.temperature);
          case "humidity":return num(item.humidity);
          case "pressure":return num(item.surfacePressure);
          case "wind":return num(item.windSpeed);
          case "precipitation":return num(item.precipitation);
          case "cloud":return num(item.cloudCover);
          default:return null;
        }
      });
      if(values.some(value=>value!==null))series.push({name:forecastLabel,type:"line",data:values,showSymbol:false,connectNulls:false,lineStyle:{type:"dashed",width:2,color:"#64748b"}});
    }
    return baseOption(times,unit,series);
  };
  const temperatureOption=useMemo(()=>{
    const series:Record<string,unknown>[]=[];
    stations.forEach((station)=>{
      const color=colorFor(station);
      const minimum=times.map(time=>num(byStation.get(station.id)?.get(time)?.temperature_min));
      const maximum=times.map(time=>num(byStation.get(station.id)?.get(time)?.temperature_max));
      const band=minimum.map((value,i)=>value===null||maximum[i]===null?null:Math.max(0,maximum[i]!-value));
      series.push({
        name:`${station.name} range base`,type:"line",stack:`range-${station.id}`,data:minimum,
        showSymbol:false,symbol:"none",lineStyle:{opacity:0},areaStyle:{opacity:0},
        tooltip:{show:false},silent:true,legendHoverLink:false,
      });
      series.push({
        name:`${station.name} min/max range`,type:"line",stack:`range-${station.id}`,data:band,
        showSymbol:false,symbol:"none",lineStyle:{opacity:0},areaStyle:{color,opacity:0.12},
        tooltip:{show:false},silent:true,legendHoverLink:false,
      });
      series.push({
        name:station.name,type:"line",
        data:times.map(time=>{const row=byStation.get(station.id)?.get(time);const value=num(row?.temperature_avg);return value===null?null:{value,interpolated:row?.is_interpolated===true};}),
        showSymbol:false,connectNulls:false,smooth:true,itemStyle:{color},lineStyle:{width:2,color},
      });
    });
    const forecastValues=times.map(time=>num(forecastMap.get(time)?.temperature));
    if(forecastValues.some(value=>value!==null)){
      series.push({name:"Open-Meteo forecast",type:"line",data:forecastValues,showSymbol:false,connectNulls:false,lineStyle:{type:"dashed",width:2,color:"#64748b"}});
    }
    const option=baseOption(times,"°C",series);
    option.legend={show:false};
    return option;
  },[stations,times,byStation,forecastMap,forecastLabel]);
  const chartOptions=[
    {title:"Solar radiation",unit:"W/m²",option:makeOption("solar_radiation_avg","W/m²","area")},
    {title:"Humidity",unit:"%",option:makeOption("humidity_avg","%","line","humidity")},
    {title:"Atmospheric pressure",unit:"hPa",option:makeOption("pressure_avg","hPa","line","pressure")},
    {title:"Precipitation rate",unit:"mm/h",option:makeOption("precipitation_rate_avg","mm/h","bar","precipitation")},
    {title:"UV index",unit:"",option:makeOption("uv_index_avg","","area")},
    {title:"Cloud cover",unit:"%",option:makeOption("cloud_cover_avg","%","area","cloud")},
    {title:"Visibility",unit:"m",option:makeOption("visibility_avg","m","line")},
    {title:"Wind speed and gusts",unit:"km/h",option:(()=>{
      const series=makeSeries("wind_speed_avg");
      stations.forEach(station=>{const color=colorFor(station);series.push({name:`${station.name} gust`,type:"line",data:times.map(time=>num(byStation.get(station.id)?.get(time)?.wind_gust_avg)),showSymbol:false,connectNulls:false,itemStyle:{color},lineStyle:{type:"dashed",color,opacity:0.8}});});
      return baseOption(times,"km/h",series);
    })()},
  ];
  const counts=buildWindRoseCounts(rows.filter(row=>!row.is_interpolated),stations.map(station=>station.id));
  const roseOption:Record<string,unknown>={
    animation:false,tooltip:{trigger:"item"},toolbox:{right:8,top:2,feature:{restore:{}}},legend:{type:"scroll",bottom:0,textStyle:{fontSize:11}},
    polar:{radius:["12%","78%"]},angleAxis:{type:"category",data:WIND_DIRECTIONS,startAngle:90,axisLabel:{fontSize:10}},
    radiusAxis:{min:0,axisLabel:{fontSize:9}},
    series:WIND_SPEED_BANDS.map((band,index)=>({name:band.name,type:"bar",coordinateSystem:"polar",stack:"wind-speed",emphasis:{focus:"series"},data:counts[index]})),
  };
  const empty=rows.length===0||stations.length===0;
  return <div className="weather-charts">
    <section className="station-legend chart-card" aria-label="Stations and data sources">
      <div className="station-legend-heading"><h2>Stations and sources</h2><span>Same color identifies the station across all charts</span></div>
      <div className="station-legend-items">
        {stations.map((station)=><div className="station-legend-item" key={station.id}>
          <span className="station-legend-swatch" style={{backgroundColor:colorFor(station)}} aria-hidden="true" />
          <span className="station-legend-copy"><strong>{station.name}</strong><small>{sourceLabel(station.source_id)}</small></span>
        </div>)}
        {forecast && <div className="station-legend-item"><span className="station-legend-swatch forecast" aria-hidden="true" /><span className="station-legend-copy"><strong>{forecastLabel}</strong><small>Dashed line</small></span></div>}
      </div>
      <p className="station-legend-note"><span className="legend-line-solid" /> Station data <span className="legend-line-dashed" /> Forecast / wind gusts · interpolated Open-Meteo points are identified in the tooltip</p>
    </section>
    <section className="chart-card chart-card-primary">
      <div className="chart-heading"><h2>Temperature (°C)</h2><span>{granularity==="5m"?"5-minute observations":"Hourly averages"}</span></div>
      {loading?<p className="chart-empty">Loading chart data…</p>:empty?<p className="chart-empty">No data available for this range.</p>:<EChart option={temperatureOption} label="Temperature time series" height={340}/>}
    </section>
    <section className="weather-chart-grid">
      {chartOptions.map(chart=><article className="chart-card" key={chart.title}><h2>{chart.title}{chart.unit?` (${chart.unit})`:""}</h2>{loading?<p className="chart-empty">Loading chart data…</p>:empty?<p className="chart-empty">No data available for this range.</p>:<EChart option={chart.option} label={chart.title}/>}</article>)}
      <article className="chart-card"><h2>Wind rose</h2>{loading?<p className="chart-empty">Loading chart data…</p>:empty?<p className="chart-empty">No data available for this range.</p>:<EChart option={roseOption} label="Wind rose by direction and speed" height={340}/>}</article>
    </section>
  </div>;
}
