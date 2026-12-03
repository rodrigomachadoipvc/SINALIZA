import { describe, expect, it } from 'vitest';

import { formatCpu, formatMemory, parseCpu, parseMemory } from '../cluster/quantity.js';

describe('quantities', () => {
  it('parses CPU in cores and millicores', () => {
    expect(parseCpu('500m')).toBe(500);
    expect(parseCpu('1')).toBe(1000);
    expect(parseCpu('0.25')).toBe(250);
    expect(parseCpu('abc')).toBeNull();
    expect(parseCpu('0')).toBeNull();
    expect(parseCpu('-1')).toBeNull();
  });

  it('parses memory with binary and decimal suffixes', () => {
    expect(parseMemory('256Mi')).toBe(256 * 1024 ** 2);
    expect(parseMemory('1Gi')).toBe(1024 ** 3);
    expect(parseMemory('500M')).toBe(500e6);
    expect(parseMemory('1024')).toBe(1024);
    expect(parseMemory('1 GB')).toBeNull();
  });

  it('formats back to the usual units', () => {
    expect(formatCpu(1000)).toBe('1');
    expect(formatCpu(250)).toBe('250m');
    expect(formatMemory(1024 ** 3)).toBe('1Gi');
    expect(formatMemory(384 * 1024 ** 2)).toBe('384Mi');
  });
});
