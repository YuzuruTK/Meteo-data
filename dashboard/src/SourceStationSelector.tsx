import { sourceLabel } from "./source";
import type { Station } from "./types";

interface SourceStationSelectorProps {
  stationsBySource: Map<string, Station[]>;
  enabledSourceIds: ReadonlySet<string>;
  selectedStationIds: ReadonlySet<string>;
  onToggleSource: (sourceId: string, checked: boolean) => void;
  onToggleStation: (stationId: string, checked: boolean) => void;
  onSelectAllSources: (checked: boolean) => void;
  onSelectAllStations: (checked: boolean) => void;
}

export default function SourceStationSelector({
  stationsBySource,
  enabledSourceIds,
  selectedStationIds,
  onToggleSource,
  onToggleStation,
  onSelectAllSources,
  onSelectAllStations,
}: SourceStationSelectorProps) {
  return (
    <section className="source-selector source-selector-compact" aria-label="Sources and stations">
      <div className="source-selector-title">
        <div>
          <h3>Sources and stations</h3>
          <span>Choose which station series appear in the charts</span>
        </div>
        <div className="source-actions">
          <button type="button" onClick={() => onSelectAllSources(true)}>All sources</button>
          <button type="button" onClick={() => onSelectAllSources(false)}>No sources</button>
          <button type="button" onClick={() => onSelectAllStations(true)}>All stations</button>
          <button type="button" onClick={() => onSelectAllStations(false)}>No stations</button>
        </div>
      </div>
      <div className="source-groups source-groups-compact">
        {Array.from(stationsBySource, ([sourceId, sourceStations]) => {
          const sourceEnabled = enabledSourceIds.has(sourceId);
          const selectedCount = sourceStations.filter((station) => selectedStationIds.has(station.id)).length;
          return (
            <article className={`source-group source-group-compact${sourceEnabled ? " is-enabled" : " is-disabled"}`} key={sourceId}>
              <button
                className={`source-title-toggle${sourceEnabled ? " is-active" : ""}`}
                type="button"
                aria-pressed={sourceEnabled}
                onClick={() => onToggleSource(sourceId, !sourceEnabled)}
              >
                <span className="source-status-dot" />
                <strong>{sourceLabel(sourceId)}</strong>
                <small>{sourceEnabled ? "Active" : "Disabled"}</small>
              </button>
              <div className="source-station-chips">
                {sourceStations.map((station) => {
                  const selected = selectedStationIds.has(station.id);
                  return (
                    <button
                      className={`station-chip${selected ? " is-selected" : ""}`}
                      type="button"
                      key={station.id}
                      aria-pressed={selected}
                      disabled={!sourceEnabled}
                      onClick={() => onToggleStation(station.id, !selected)}
                    >
                      {station.name}
                    </button>
                  );
                })}
              </div>
              <span className="source-selection-count">
                {selectedCount} / {sourceStations.length} stations selected
              </span>
            </article>
          );
        })}
      </div>
    </section>
  );
}
