import { describe, expect, it } from 'vitest';
import { applyExtraPermissions, type Person } from './people.js';

const person = (role: string, permissions: string[]): Person => ({ id: role, name: role, tenant: 't', business: 'b', role, ns: '', description: '', permissions });

describe('permissions a domain repo asks for', () => {
  it('adds them to every person with that role, once', () => {
    const people = [person('manager', ['vehicles:read']), person('driver', ['vehicles:read'])];
    applyExtraPermissions(people, '{"manager":["parts:read","vehicles:read"]}');
    expect(people[0]!.permissions).toEqual(['vehicles:read', 'parts:read']);
    expect(people[1]!.permissions).toEqual(['vehicles:read']);
  });

  it('ignores what is not JSON, and what is not a list of names', () => {
    const people = [person('manager', ['a'])];
    applyExtraPermissions(people, 'nope');
    applyExtraPermissions(people, '{"manager":"parts:read"}');
    expect(people[0]!.permissions).toEqual(['a']);
  });
});
