import { expect, it } from 'vitest';
import { categoryForNewSkill, groupResumeSkills } from '../src/resumePresentation';
import { findJobKeywords } from '../src/resumeKeywords';

it('derives unfamiliar tools and categories from the posting and preserves matching resume headings', () => {
  const description = 'Spatial workflows: FluxMap, GeoLoom\nTools: ArborFlow';
  expect(findJobKeywords(description)).toEqual(expect.arrayContaining(['FluxMap', 'GeoLoom', 'ArborFlow']));
  expect(categoryForNewSkill('GeoLoom', [], description)).toBe('Spatial workflows');
  expect(categoryForNewSkill('GeoLoom', [{ name: 'FluxMap', category: 'Map design' }], description)).toBe('Map design');
  expect(categoryForNewSkill('GeoLoom', [], 'Field systems: GeoLoom, ArborFlow')).toBe('Field systems');
  expect(categoryForNewSkill('ArborFlow', [], description)).toBeUndefined();
});

it('leaves ungrouped names visible without assigning a fixed heading', () => {
  expect(groupResumeSkills([{ name: 'AJAX' }, { name: 'ajax' }, { name: 'OtherTool', category: 'My toolkit' }])).toEqual([
    { category: '', names: ['AJAX'] },
    { category: 'My toolkit', names: ['OtherTool'] },
  ]);
});

it('ignores location and compensation lists in posting metadata', () => {
  expect(findJobKeywords('Location: Toronto, Canada\nBenefits: Dental, Vision\nTools: GeoLoom')).toEqual(['GeoLoom']);
});
