/**
 * Fence text with a label (matches remote's fence function)
 * Used to clearly delimit sections in prompts
 */
export function fence(text: string, label: string): string {
  const fenceChar = '=';
  const fenceLine = fenceChar.repeat(60);
  return `${fenceLine}\n${label}\n${fenceLine}\n${text}\n${fenceLine}\nEND ${label}\n${fenceLine}`;
}