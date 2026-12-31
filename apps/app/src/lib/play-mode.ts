export type PlayMode = 'sequence' | 'shuffle' | 'repeat-one'

export const playModes: PlayMode[] = ['sequence', 'shuffle', 'repeat-one']

export function isPlayMode(value: unknown): value is PlayMode {
  return value === 'sequence' || value === 'shuffle' || value === 'repeat-one'
}
