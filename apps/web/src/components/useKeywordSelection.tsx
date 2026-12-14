import { useState } from 'react';

export function useKeywordSelection(forSkills = false) {
  const [multiple, setMultiple] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const clear = () => setSelected([]);
  function choose(term: string, generate: (term: string) => void) {
    if (!multiple) return generate(term);
    setSelected(items => items.includes(term) ? items.filter(item => item !== term)
      : items.length < 8 ? [...items, term] : items);
  }
  const controls = <div className="flex flex-wrap items-center gap-2 text-sm">
    <label className="flex items-center gap-2 font-medium">
      <input type="checkbox" checked={multiple} onChange={event => { setMultiple(event.target.checked); clear(); }} />
      Select multiple keywords
    </label>
    {multiple && <>
      <span aria-live="polite">{selected.length} of 8 selected</span>
      {!!selected.length && <button type="button" className="underline" onClick={clear}>Clear</button>}
      <p className="basis-full text-xs">{forSkills ? 'Choose missing skills, then add them together.' : 'Choose terms, then generate one suggestion using them together.'}</p>
    </>}
  </div>;
  return { multiple, selected, clear, controls, choose };
}
