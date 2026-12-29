import { PauseIcon, PlayIcon } from '@shared/icons';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { CanvasItem } from '@shared/domain';
import type { LineageNodeRole } from '../../logic/lineage';
import { BaseCanvasNode } from './BaseCanvasNode';

const WAVE_BARS = [38, 62, 48, 84, 56, 92, 44, 70, 88, 52, 66, 40, 76, 58, 82, 46, 68, 36, 60, 48];

function formatSeconds(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export interface AudioPlayerCardProps {
  item: CanvasItem;
  selected?: boolean;
  lineageRole?: LineageNodeRole;
}

/**
 * Lattice AudioPlayerCard extending BaseCanvasNode:
 * - Compact inline play/pause toggle
 * - Interactive waveform progress bars
 * - Plays real HTML5 Audio when `displayUrl` exists, otherwise simulates a visual preview
 */
export function AudioPlayerCard({ item, selected, lineageRole }: AudioPlayerCardProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const totalSec =
    typeof item.metadata.durationSec === 'number' && item.metadata.durationSec > 0
      ? item.metadata.durationSec
      : 28;
  const [playing, setPlaying] = useState(false);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!playing || item.displayUrl) {
      return;
    }
    const timer = window.setInterval(() => {
      setElapsed((prev) => {
        if (prev + 0.25 >= totalSec) {
          setPlaying(false);
          return 0;
        }
        return prev + 0.25;
      });
    }, 250);
    return () => window.clearInterval(timer);
  }, [playing, item.displayUrl, totalSec]);

  const handleToggle = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation();
    const audio = audioRef.current;
    if (audio && item.displayUrl) {
      if (playing) {
        audio.pause();
        setPlaying(false);
      } else {
        void audio.play().catch(() => {});
        setPlaying(true);
      }
      return;
    }
    setPlaying((prev) => !prev);
  };

  const progressRatio = totalSec > 0 ? Math.min(1, elapsed / totalSec) : 0;

  return (
    <BaseCanvasNode
      item={item}
      selected={selected}
      lineageRole={lineageRole}
      floatingLabel={item.title}
      className="fl-rf-node--audio"
    >
      <div className="fl-rf-audio-body">
        {item.displayUrl ? (
          <audio
            ref={audioRef}
            src={item.displayUrl}
            preload="metadata"
            onTimeUpdate={(e) => setElapsed(e.currentTarget.currentTime)}
            onEnded={() => {
              setPlaying(false);
              setElapsed(0);
            }}
          />
        ) : null}
        <button
          type="button"
          className={
            playing
              ? 'fl-rf-audio-play is-playing nodrag nopan'
              : 'fl-rf-audio-play nodrag nopan'
          }
          aria-label={playing ? `暂停 ${item.title}` : `播放 ${item.title}`}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={handleToggle}
        >
          {playing ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
        </button>
        <div className="fl-rf-audio-track">
          <div className="fl-rf-audio-wave" aria-hidden="true">
            {WAVE_BARS.map((height, idx) => {
              const active = idx / WAVE_BARS.length <= progressRatio;
              return (
                <span
                  key={idx}
                  className={active ? 'fl-rf-audio-bar is-active' : 'fl-rf-audio-bar'}
                  style={{ height: `${height}%` }}
                />
              );
            })}
          </div>
          <div className="fl-rf-audio-meta">
            <MiddleEllipsis className="fl-rf-audio-file-name" text={item.title}/>
            <span className="fl-rf-audio-time">
              {formatSeconds(elapsed)} / {formatSeconds(totalSec)}
            </span>
          </div>
        </div>
      </div>
    </BaseCanvasNode>
  );
}
