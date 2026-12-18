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
