import { useEffect, useRef } from "react";
interface Props { option: Record<string, unknown>; className?: string; height?: number; label: string; }
export default function EChart({ option, className = "", height = 300, label }: Props) {
  const elementRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<ReturnType<NonNullable<typeof window.echarts>["init"]> | null>(null);
  useEffect(() => {
    const element = elementRef.current;
    const library = window.echarts;
    if (!element || !library) return;
    const chart = library.init(element, undefined, { renderer: "canvas" });
    chartRef.current = chart;
    chart.setOption(option, { notMerge: true, lazyUpdate: true });
    const resize = () => chart.resize();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    observer?.observe(element);
    window.addEventListener("resize", resize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", resize);
      chart.dispose();
      chartRef.current = null;
    };
  }, []);
  useEffect(() => {
    chartRef.current?.setOption(option, { notMerge: true, lazyUpdate: true });
  }, [option]);
  return <div ref={elementRef} className={`echart ${className}`} style={{ height }} role="img" aria-label={label} />;
}
