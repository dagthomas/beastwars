// Cheeky generated callsigns for new players: crude, silly, a bit rude,
// never hateful. Words are glued together in a few patterns and kept to
// the 16 characters a callsign allows.

const ADJ = [
  'Soggy', 'Crusty', 'Moist', 'Sweaty', 'Stinky', 'Greasy', 'Saggy', 'Chunky', 'Musty', 'Farty',
  'Lumpy', 'Sticky', 'Hairy', 'Wonky', 'Flabby', 'Smelly', 'Grumpy', 'Dodgy', 'Crispy', 'Soggy',
  'Leaky', 'Itchy', 'Gassy', 'Pasty', 'Clammy', 'Squishy', 'Burpy', 'Drooly', 'Scabby', 'Tipsy',
  'Feral', 'Rancid', 'Chubby', 'Floppy', 'Wobbly', 'Mangy', 'Dank', 'Gooey', 'Bald', 'Wet',
];
const NOUN = [
  'Butt', 'Bum', 'Nugget', 'Pants', 'Armpit', 'Toenail', 'Wart', 'Sausage', 'Plonker', 'Muppet',
  'Numpty', 'Pillock', 'Tosspot', 'Goblin', 'Weasel', 'Muffin', 'Pickle', 'Noodle', 'Gremlin', 'Turnip',
  'Knickers', 'Belly', 'Buns', 'Bogey', 'Dingus', 'Doofus', 'Nimrod', 'Goober', 'Twit', 'Git',
  'Meatball', 'Crumpet', 'Donkey', 'Hamster', 'Walrus', 'Kebab', 'Trumpet', 'Pudding', 'Spud', 'Biscuit',
];
const DOER = ['Sniffer', 'Licker', 'Muncher', 'Slapper', 'Tickler', 'Wrangler', 'Botherer', 'Fondler', 'Gobbler', 'Nibbler', 'Squeezer', 'Whacker'];
const TITLE = ['Sir', 'Lord', 'Dr', 'Big', 'Lil', 'Mr', 'Mrs', 'Captain', 'Uncle', 'Auntie', 'King', 'Baron'];

const pick = (a, rnd) => a[Math.floor(rnd() * a.length)];

export function rudeName(rnd = Math.random) {
  for (let tries = 0; tries < 40; tries++) {
    const r = rnd();
    let name;
    if (r < 0.45) name = pick(ADJ, rnd) + pick(NOUN, rnd);                 // SoggyNugget
    else if (r < 0.75) name = pick(NOUN, rnd) + pick(DOER, rnd);           // ArmpitSniffer
    else if (r < 0.92) name = pick(TITLE, rnd) + pick(NOUN, rnd);          // LordPickle
    else name = pick(ADJ, rnd) + pick(NOUN, rnd) + (10 + Math.floor(rnd() * 90)); // MoistMuffin69
    if (name.length <= 16) return name;
  }
  return pick(ADJ, rnd) + 'Git';
}
