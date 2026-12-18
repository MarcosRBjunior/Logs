import { describe, expect, it } from 'vitest';
import { DockerStreamDemuxer, LineSplitter, splitDockerTimestamp } from './docker-stream.js';
import { MAX_MESSAGE_CHARS } from './parse-line.js';
import { frame } from './test-helpers.js';

describe('DockerStreamDemuxer', () => {
  it('[FR-11] splits stdout and stderr frames', () => {
    const frames = new DockerStreamDemuxer().push(Buffer.concat([frame(1, 'out\n'), frame(2, 'err\n')]));
    expect(frames.map((f) => [f.stream, f.payload.toString()])).toEqual([
      ['stdout', 'out\n'],
      ['stderr', 'err\n'],
    ]);
  });

  it('[FR-11] reassembles frames split across chunks', () => {
    const demuxer = new DockerStreamDemuxer();
    const bytes = frame(1, 'hello world\n');
    expect(demuxer.push(bytes.subarray(0, 5))).toEqual([]);
    expect(demuxer.push(bytes.subarray(5, 12))).toEqual([]);
    expect(demuxer.push(bytes.subarray(12)).map((f) => f.payload.toString())).toEqual(['hello world\n']);
  });
});

describe('LineSplitter', () => {
  it('[FR-11] emits complete lines only, keeping the remainder and dropping blanks and CR', () => {
    const splitter = new LineSplitter();
    expect(splitter.push(Buffer.from('a\r\nb'))).toEqual(['a']);
    expect(splitter.push(Buffer.from('c\n\n'))).toEqual(['bc']);
  });

  it('[FR-11] does not break multi-byte characters split across payloads', () => {
    const splitter = new LineSplitter();
    const bytes = Buffer.from('café\n', 'utf8');
    expect(splitter.push(bytes.subarray(0, 4))).toEqual([]); // cuts inside the two-byte "é"
    expect(splitter.push(bytes.subarray(4))).toEqual(['café']);
  });

  it('[FR-11] force-emits a partial line once it exceeds the message cap, so memory stays bounded', () => {
    const splitter = new LineSplitter();
    const chunk = 'x'.repeat(MAX_MESSAGE_CHARS / 2);
    expect(splitter.push(Buffer.from(chunk))).toEqual([]);
    expect(splitter.push(Buffer.from(chunk))).toEqual([]);
    const emitted = splitter.push(Buffer.from('yy'));
    expect(emitted).toEqual([`${chunk}${chunk}yy`]);
    expect(splitter.push(Buffer.from('tail\n'))).toEqual(['tail']);
  });

  it('[FR-11] end() returns the trailing partial line once and resets', () => {
    const splitter = new LineSplitter();
    expect(splitter.push(Buffer.from('done\nno newline at the end\r'))).toEqual(['done']);
    expect(splitter.end()).toEqual(['no newline at the end']);
    expect(splitter.end()).toEqual([]);
  });
});

describe('splitDockerTimestamp', () => {
  it('[FR-11] strips the RFC3339Nano prefix and normalizes it to milliseconds', () => {
    expect(splitDockerTimestamp('2026-12-16T12:00:00.123456789Z hello world')).toEqual({
      timestamp: '2026-12-16T12:00:00.123Z',
      text: 'hello world',
    });
  });

  it('[FR-11] leaves lines without a timestamp untouched', () => {
    expect(splitDockerTimestamp('no timestamp')).toEqual({ timestamp: null, text: 'no timestamp' });
  });
});
