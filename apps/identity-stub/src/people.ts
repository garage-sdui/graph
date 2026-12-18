export interface Person {
  id: string; name: string; tenant: string; business: string; role: string; ns: string; description: string; permissions: string[];
}

const manager = ['vehicles:read', 'vehicles:write', 'drivers:read', 'drivers:license', 'upkeep:read', 'upkeep:request', 'upkeep:manage', 'studio:view'];

/** Made-up people for the demo sign-in. */
export const PEOPLE: Person[] = [
  { id: 'dana', name: 'Dana', tenant: 'northside', business: 'Northside Bakery', role: 'manager', ns: '', description: 'Manages the bakery\'s vehicles. Sees everything at Northside, license numbers included.', permissions: manager },
  { id: 'lee', name: 'Lee', tenant: 'northside', business: 'Northside Bakery', role: 'driver', ns: '', description: 'A driver at Northside. Sees their own vehicle and can ask for service.', permissions: ['vehicles:read', 'upkeep:read', 'upkeep:request'] },
  { id: 'priya', name: 'Priya', tenant: 'harbor', business: 'Harbor Florist', role: 'manager', ns: '', description: 'Manages the florist\'s vehicles. Sees nothing of Northside\'s.', permissions: manager },
  { id: 'sam', name: 'Sam', tenant: 'platform', business: 'Garage platform', role: 'publisher', ns: '*', description: 'Publishes in the studio, for every team.', permissions: ['studio:view', 'studio:publish'] },
  { id: 'vera', name: 'Vera', tenant: 'platform', business: 'Vehicles team', role: 'editor', ns: 'vehicles,drivers', description: 'Edits the vehicles team\'s screens in the studio.', permissions: ['studio:view', 'studio:publish'] },
  { id: 'uma', name: 'Uma', tenant: 'platform', business: 'Upkeep team', role: 'editor', ns: 'upkeep', description: 'Edits the upkeep team\'s screens in the studio.', permissions: ['studio:view', 'studio:publish'] },
];

/** What a team's command line signs in as. */
export const TEAMS: Record<string, { ns: string }> = { 'team-vehicles': { ns: 'vehicles,drivers' }, 'team-upkeep': { ns: 'upkeep' }, 'team-platform': { ns: '*' } };

/**
 * A real identity provider decides who may do what; this stand-in is told by the stack. A domain repo lists
 * what each role of person may do in its own area in deploy/permissions.json, and the stack passes them all on
 * here as GARAGE_EXTRA_PERMISSIONS, for example {"manager":["parts:read"],"driver":["parts:read"]}.
 */
export function applyExtraPermissions(people: Person[], raw = process.env.GARAGE_EXTRA_PERMISSIONS): Person[] {
  if (!raw) return people;
  let extra: Record<string, unknown>;
  try {
    extra = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    console.error('GARAGE_EXTRA_PERMISSIONS is not JSON: ignored.');
    return people;
  }
  for (const person of people) {
    const more = extra[person.role];
    if (Array.isArray(more)) person.permissions = [...new Set([...person.permissions, ...more.filter((p): p is string => typeof p === 'string')])];
  }
  return people;
}
applyExtraPermissions(PEOPLE);
