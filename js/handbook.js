'use strict';
/*
 * The Handbook: building projects with step-by-step instructions. The guide card checks the board
 * as you work, ticks each step off when it's done, and makes the part you need glow in the palette.
 *
 * A step is { text, check, part?, hint?, once? }: `check()` looks at the board and says whether the
 * step is done. Building steps are checked again and again, in order, so pulling out an earlier wire
 * sends you back to that step. "Doing" steps (marked `once`, and every project's last step) stay
 * ticked once you've done them: letting go of the doorbell button doesn't undo ringing it.
 */

const HANDBOOK_DONE_KEY = 'circuit-playground-handbook-done';

/* ---------- checking the board ---------- */

const partsOf = type => circuit.comps.filter(c => c.type === type);
const has = (type, n = 1) => partsOf(type).length >= n;

// Is there a wire from a `fromType` part's plug to a `toType` part's plug? (Plugs are optional.)
function wired(fromType, fromPlug, toType, toPlug) {
  return countWires(fromType, fromPlug, toType, toPlug) > 0;
}
function countWires(fromType, fromPlug, toType, toPlug) {
  return circuit.wires.filter(w => {
    const a = compById(w.from.c), b = compById(w.to.c);
    return a && b && a.type === fromType && (!fromPlug || w.from.p === fromPlug) && b.type === toType && (!toPlug || w.to.p === toPlug);
  }).length;
}
// Something of this type is getting power (a lit bulb, a buzzing buzzer...).
const powered = (type, n = 1) => partsOf(type).filter(c => getRt(c).in.in).length >= n;
const screenShows = v => partsOf('lcd').some(c => getRt(c).in.in === v);
const switchesOn = type => partsOf(type).filter(c => c.state.on).length;
// A kit part sitting on a chassis mounting spot whose name starts with `spot`.
const isKitChassis = c => c.type === 'chassis2' || c.type === 'chassis4' || c.type === 'chassisCar';
const mountedOn = (type, spot) => circuit.comps.some(ch => isKitChassis(ch) &&
  boxMembers(ch).map(compById).some(p => p && p.type === type && mountZone(ch, p)?.name.startsWith(spot)));
// Parts on a Car Chassis, and how many of a type sit on car spots whose names start with `spot`.
const carParts = () => circuit.comps.filter(c => c.type === 'chassisCar').flatMap(ch => boxMembers(ch).map(compById).filter(Boolean));
const onCar = type => carParts().some(p => p.type === type);
const onCarSpots = (type, spot) => circuit.comps.filter(c => c.type === 'chassisCar')
  .reduce((n, ch) => n + boxMembers(ch).map(compById).filter(p => p && p.type === type && mountZone(ch, p)?.name.startsWith(spot)).length, 0);
// Wires from a motor on the car to wheels on its back spots.
const carMotorToBackWheels = () => {
  const ids = new Set(carParts().map(p => p.id));
  return circuit.wires.filter(w => {
    const m = compById(w.from.c), wh = compById(w.to.c);
    if (!m || !wh || m.type !== 'motor' || wh.type !== 'wheel' || !ids.has(m.id) || !ids.has(wh.id)) return false;
    const ch = circuit.comps.find(c => c.type === 'chassisCar' && boxMembers(c).includes(wh.id));
    return mountZone(ch, wh)?.name.startsWith('wheelB');
  }).length;
};
// A Number Dial set to `value`, wired into a `toType` part's `plug`.
const dialInto = (toType, plug, value) => circuit.wires.some(w => {
  const d = compById(w.from.c), t = compById(w.to.c);
  return d && t && d.type === 'dial' && d.state.value === value && t.type === toType && w.to.p === plug;
});
const registerAt = v => partsOf('register').some(r => r.state.value === v);
// The kit car's ↑ key is being held, and the car isn't moving.
const upHeldButStopped = () => partsOf('key').some(k => k.state.code === 'ArrowUp' && getRt(k).out.out) &&
  circuit.comps.some(c => c.type === 'chassisCar' && getRt(c).pose && getRt(c).pose.left === 0);
const frontDistance = () => { const s = partsOf('kitDist').find(d => typeof getRt(d).reading === 'number'); return s ? getRt(s).reading : null; };
// The motor driver is sending motor A some power, but not much.
const drivingSlowly = () => partsOf('driver').some(d => getRt(d).out.aP > 0 && getRt(d).out.aP < 0.5);
const inputsWiredTo = (toType, plug) => ['onoff', 'key', 'switch', 'button'].some(t => wired(t, 'out', toType, plug));

// How many parts of this type are on a robot chassis.
const onChassisCount = type => circuit.comps.filter(isKitChassis)
  .reduce((n, ch) => n + boxMembers(ch).map(compById).filter(p => p && p.type === type).length, 0);
const onChassis = type => onChassisCount(type) > 0;

/* ---------- the projects ---------- */

const HANDBOOK = [
  {
    chapter: 'Getting started',
    projects: [
      {
        id: 'bulb', icon: '💡', title: 'Light a bulb',
        intro: 'Every circuit needs power. Let\'s use a battery to light a bulb.',
        steps: [
          { text: 'Drag a Battery onto the board.', part: 'battery', check: () => has('battery') },
          { text: 'Drag a Light Bulb onto the board.', part: 'bulb', check: () => has('bulb') },
          { text: 'Draw a wire from the battery\'s dot to the bulb\'s dot.', hint: 'Press on the dot on the right of the battery, drag to the bulb, and let go.', check: () => wired('battery', 'out', 'bulb', 'in') },
          { text: 'Your bulb is lit! Tap the bulb to change its colour.', check: () => powered('bulb') && partsOf('bulb').some(b => b.state.color !== 0) },
        ],
      },
      {
        id: 'switch', icon: '🎚️', title: 'A light switch',
        intro: 'A switch lets you choose when the power gets through.',
        steps: [
          { text: 'Add a Battery, a Switch and a Light Bulb.', part: 'switch', check: () => has('battery') && has('switch') && has('bulb') },
          { text: 'Wire the battery to the switch\'s left dot.', check: () => wired('battery', 'out', 'switch', 'in') },
          { text: 'Wire the switch\'s right dot to the bulb.', check: () => wired('switch', 'out', 'bulb', 'in') },
          { text: 'Tap the switch to turn it ON.', hint: 'Tap the switch without dragging it.', check: () => powered('bulb') },
        ],
      },
      {
        id: 'doorbell', icon: '🔔', title: 'A doorbell',
        intro: 'A push button only lets power through while you hold it down.',
        steps: [
          { text: 'Add a Battery, a Push Button and a Buzzer.', part: 'buzzer', check: () => has('battery') && has('button') && has('buzzer') },
          { text: 'Wire the battery to the push button.', check: () => wired('battery', 'out', 'button', 'in') },
          { text: 'Wire the push button to the buzzer.', check: () => wired('button', 'out', 'buzzer', 'in') },
          { text: 'Hold the red button down to ring the bell!', hint: 'Turn on 🔊 Sound at the top if you can\'t hear it.', check: () => powered('buzzer') },
        ],
      },
      {
        id: 'twobulbs', icon: '✨', title: 'Two bulbs, one battery',
        intro: 'One wire can go to lots of places at once.',
        steps: [
          { text: 'Add a Battery and two Light Bulbs.', part: 'bulb', check: () => has('battery') && has('bulb', 2) },
          { text: 'Wire the battery to the first bulb.', check: () => countWires('battery', 'out', 'bulb', 'in') >= 1 },
          { text: 'Now draw a second wire from the same battery dot to the other bulb.', hint: 'You can start as many wires as you like from one dot.', check: () => powered('bulb', 2) },
        ],
      },
    ],
  },
  {
    chapter: 'Logic gates',
    projects: [
      {
        id: 'and', icon: '🤝', title: 'AND: both switches',
        intro: 'An AND gate is ON only when BOTH its inputs are ON.',
        steps: [
          { text: 'Add two On/Off Switches.', part: 'onoff', check: () => has('onoff', 2) },
          { text: 'Add an AND gate and a Light Bulb.', part: 'and', check: () => has('and') && has('bulb') },
          { text: 'Wire each switch to one of the AND gate\'s two dots.', check: () => countWires('onoff', 'out', 'and') >= 2 },
          { text: 'Wire the AND gate to the bulb.', check: () => wired('and', 'out', 'bulb', 'in') },
          { text: 'Turn on just one switch. Is the bulb on? Now turn on both!', check: () => switchesOn('onoff') >= 2 && powered('bulb') },
        ],
      },
      {
        id: 'or', icon: '🔀', title: 'OR: either switch',
        intro: 'An OR gate is ON when EITHER input is ON (or both).',
        steps: [
          { text: 'Add two On/Off Switches, an OR gate and a Light Bulb.', part: 'or', check: () => has('onoff', 2) && has('or') && has('bulb') },
          { text: 'Wire both switches into the OR gate.', check: () => countWires('onoff', 'out', 'or') >= 2 },
          { text: 'Wire the OR gate to the bulb.', check: () => wired('or', 'out', 'bulb', 'in') },
          { text: 'Light the bulb with only ONE switch on.', check: () => switchesOn('onoff') === 1 && powered('bulb') },
        ],
      },
      {
        id: 'not', icon: '🙃', title: 'NOT: the upside-down switch',
        intro: 'A NOT gate flips things: ON becomes OFF, and OFF becomes ON.',
        steps: [
          { text: 'Add an On/Off Switch, a NOT gate and a Light Bulb.', part: 'not', check: () => has('onoff') && has('not') && has('bulb') },
          { text: 'Wire the switch into the NOT gate.', check: () => wired('onoff', 'out', 'not', 'a') },
          { text: 'Wire the NOT gate to the bulb.', check: () => wired('not', 'out', 'bulb', 'in') },
          { text: 'The bulb is on while the switch is OFF! Turn the switch on and off to see.', check: () => switchesOn('onoff') === 0 && powered('bulb') },
        ],
      },
      {
        id: 'night', icon: '🌙', title: 'A night light',
        intro: 'Use a sensor and a NOT gate to make a light that comes on in the dark.',
        steps: [
          { text: 'Add a Light Sensor, a NOT gate and a Light Bulb.', part: 'lightsensor', check: () => has('lightsensor') && has('not') && has('bulb') },
          { text: 'Wire the light sensor into the NOT gate, and the NOT gate to the bulb.', check: () => wired('lightsensor', 'out', 'not', 'a') && wired('not', 'out', 'bulb', 'in') },
          { text: 'Tap the light sensor to make it night.', check: () => partsOf('lightsensor').some(c => !c.state.day) && powered('bulb') },
        ],
      },
      {
        id: 'xor', icon: '🪜', title: 'XOR: the stair light',
        intro: 'An XOR gate is ON when its two inputs are DIFFERENT. Stair lights are wired like this.',
        steps: [
          { text: 'Add two On/Off Switches, an XOR gate and a Light Bulb.', part: 'xor', check: () => has('onoff', 2) && has('xor') && has('bulb') },
          { text: 'Wire both switches into the XOR gate, and the XOR gate to the bulb.', check: () => countWires('onoff', 'out', 'xor') >= 2 && wired('xor', 'out', 'bulb', 'in') },
          { text: 'Turn ONE switch on: the light comes on.', once: true, check: () => switchesOn('onoff') === 1 && powered('bulb') },
          { text: 'Now turn the OTHER switch on too: the light goes off!', check: () => switchesOn('onoff') === 2 && !powered('bulb') },
        ],
      },
    ],
  },
  {
    chapter: 'Memory & time',
    projects: [
      {
        id: 'lamp', icon: '💡', title: 'A one-button lamp',
        intro: 'A Toggle chip remembers ON or OFF. Each press flips it.',
        steps: [
          { text: 'Add a Battery, a Push Button, a Toggle Chip and a Light Bulb.', part: 'toggle', check: () => has('battery') && has('button') && has('toggle') && has('bulb') },
          { text: 'Wire battery → push button → the toggle chip\'s "flip" dot.', check: () => wired('battery', 'out', 'button', 'in') && wired('button', 'out', 'toggle', 'flip') },
          { text: 'Wire the toggle chip to the bulb.', check: () => wired('toggle', 'out', 'bulb', 'in') },
          { text: 'Press the button once: the lamp stays on, even after you let go!', check: () => powered('bulb') },
        ],
      },
      {
        id: 'blink', icon: '⏱️', title: 'A blinking light',
        intro: 'A Blinker turns itself on and off, over and over.',
        steps: [
          { text: 'Add a Blinker and a Light Bulb.', part: 'clock', check: () => has('clock') && has('bulb') },
          { text: 'Wire the blinker to the bulb.', check: () => wired('clock', 'out', 'bulb', 'in') },
          { text: 'Tap the blinker to make it blink fast.', check: () => partsOf('clock').some(c => c.state.speed === 2) },
        ],
      },
      {
        id: 'hallway', icon: '⏳', title: 'A hallway light',
        intro: 'A Timer chip keeps its output on for a few seconds after you let go.',
        steps: [
          { text: 'Add a Battery, a Push Button, a Timer Chip and a Light Bulb.', part: 'timer', check: () => has('battery') && has('button') && has('timer') && has('bulb') },
          { text: 'Wire battery → push button → the timer\'s "start" dot.', check: () => wired('battery', 'out', 'button', 'in') && wired('button', 'out', 'timer', 'start') },
          { text: 'Wire the timer to the bulb.', check: () => wired('timer', 'out', 'bulb', 'in') },
          { text: 'Add a Number Dial and wire it to the timer\'s "secs" dot. Set it to 3.', part: 'dial', check: () => wired('dial', 'out', 'timer', 'secs') && partsOf('dial').some(d => d.state.value === 3) },
          { text: 'Press the button and count how long the light stays on!', check: () => powered('bulb') },
        ],
      },
      {
        id: 'traffic', icon: '🚦', title: 'Traffic lights',
        intro: 'A Ticker ticks every few seconds, and a Sequencer moves on one step each tick.',
        steps: [
          { text: 'Add a Ticker and a 3-Step Sequencer.', part: 'seq3', check: () => has('ticker') && has('seq3') },
          { text: 'Wire the ticker to the sequencer\'s "step" dot.', check: () => wired('ticker', 'out', 'seq3', 'step') },
          { text: 'Add three Light Bulbs and wire one to each sequencer output.', part: 'bulb', check: () => countWires('seq3', null, 'bulb', 'in') >= 3 },
          { text: 'Tap the bulbs to make them red, yellow and green.', check: () => new Set(partsOf('bulb').map(b => b.state.color)).size >= 3 },
        ],
      },
    ],
  },
  {
    chapter: 'Numbers',
    projects: [
      {
        id: 'screen', icon: '📟', title: 'Show a number',
        intro: 'Numbers travel along thick purple wires.',
        steps: [
          { text: 'Add a Number Dial and a Number Screen.', part: 'lcd', check: () => has('dial') && has('lcd') },
          { text: 'Wire the dial to the screen.', check: () => wired('dial', 'out', 'lcd', 'in') },
          { text: 'Use the arrows to make the screen show 7.', check: () => screenShows(7) },
        ],
      },
      {
        id: 'adding', icon: '➕', title: 'An adding machine',
        intro: 'The Adder Chip adds two numbers together.',
        steps: [
          { text: 'Add two Number Dials, an Adder Chip and a Number Screen.', part: 'adder', check: () => has('dial', 2) && has('adder') && has('lcd') },
          { text: 'Wire one dial to the adder\'s "a" dot and the other to "b".', check: () => wired('dial', 'out', 'adder', 'a') && wired('dial', 'out', 'adder', 'b') },
          { text: 'Wire the adder to the screen.', check: () => wired('adder', 'out', 'lcd', 'in') },
          { text: 'Set the dials so the screen shows 10.', check: () => screenShows(10) },
        ],
      },
      {
        id: 'bigger', icon: '⚖️', title: 'Which is bigger?',
        intro: 'The Compare Chip tells you whether one number is smaller, the same, or bigger.',
        steps: [
          { text: 'Add two Number Dials, a Compare Chip and a Light Bulb.', part: 'compare', check: () => has('dial', 2) && has('compare') && has('bulb') },
          { text: 'Wire the dials into the compare chip\'s A and B dots.', check: () => wired('dial', 'out', 'compare', 'a') && wired('dial', 'out', 'compare', 'b') },
          { text: 'Wire the "A > B" dot to the bulb.', check: () => wired('compare', 'gt', 'bulb', 'in') },
          { text: 'Make A bigger than B to light the bulb.', check: () => powered('bulb') },
        ],
      },
      {
        id: 'presses', icon: '🔢', title: 'Count the presses',
        intro: 'A Counter adds one every time its input turns on.',
        steps: [
          { text: 'Add a Battery, a Push Button, a Counter and a Number Screen.', part: 'counter', check: () => has('battery') && has('button') && has('counter') && has('lcd') },
          { text: 'Wire battery → push button → the counter\'s "count" dot.', check: () => wired('battery', 'out', 'button', 'in') && wired('button', 'out', 'counter', 'clk') },
          { text: 'Wire the counter to the screen.', check: () => wired('counter', 'out', 'lcd', 'in') },
          { text: 'Press the button 3 times.', check: () => screenShows(3) },
        ],
      },
    ],
  },
  {
    chapter: 'Robots',
    projects: [
      {
        id: 'kitrobot', icon: '🔧', title: 'Build a robot',
        intro: 'Put a real robot together: wheels, motors, a motor driver and a battery pack.',
        steps: [
          { text: 'Drag a Two-Wheel Chassis onto the board.', part: 'chassis2', check: () => has('chassis2') },
          { text: 'Drop a Wheel on each of the two wheel spots.', part: 'wheel', hint: 'The wheel spots are in the middle row, marked "Left wheel" and "Right wheel".', check: () => mountedOn('wheel', 'wheelL') && mountedOn('wheel', 'wheelR') },
          { text: 'Put two Motors in the electronics bay.', part: 'motor', check: () => onChassisCount('motor') >= 2 },
          { text: 'Join each motor\'s "shaft" to a wheel with an axle (a grey wire).', check: () => countWires('motor', 'shaft', 'wheel', 'shaft') >= 2 },
          { text: 'Add a Battery Pack and a Motor Driver Chip to the bay.', part: 'driver', check: () => onChassis('kitBattery') && onChassis('driver') },
          { text: 'Wire the battery pack\'s "motors" dot to the driver\'s "power" dot.', check: () => wired('kitBattery', 'motor', 'driver', 'power') },
          { text: 'Wire the driver\'s A + and A − to one motor, and B + and B − to the other.', hint: '+ goes to + and − goes to −. Swap them and the motor spins backwards!', check: () => countWires('driver', null, 'motor') >= 4 },
          { text: 'Add two On/Off Switches and wire them to the driver\'s "A fwd" and "B fwd".', part: 'onoff', check: () => wired('onoff', 'out', 'driver', 'fwdA') && wired('onoff', 'out', 'driver', 'fwdB') },
          { text: 'Turn both switches on and watch your robot drive in the Arena!', check: () => circuit.comps.some(c => c.type === 'chassis2' && getRt(c).pose && (getRt(c).pose.left > 0 && getRt(c).pose.right > 0)) },
        ],
      },
      {
        id: 'robotToCar', icon: '🚗', title: 'Turn your robot into a car', startFrom: 'kitDrive',
        intro: 'Start with your first kit robot and rebuild it as a car: driven back wheels, steered front wheels and a speed control.',
        steps: [
          { text: 'Drag a Car Chassis onto the board, next to the robot.', part: 'chassisCar', hint: 'Drop it to the right of the robot, where there\'s space.', check: () => has('chassisCar') },
          { text: 'Move the Battery Pack, the Motor Driver and the LEFT motor into the car\'s electronics bay.', hint: 'Drag each one from the robot\'s bay into the car\'s bay. Their wires come with them.', check: () => onCar('kitBattery') && onCar('driver') && onCar('motor') },
          { text: 'Move both wheels onto the car\'s two BACK wheel spots.', check: () => onCarSpots('wheel', 'wheelB') >= 2 },
          { text: 'Join the car\'s motor shaft to BOTH back wheels with axles.', hint: 'Drag from the motor\'s "shaft" dot to each back wheel\'s "axle" dot. One motor can turn two wheels.', check: () => carMotorToBackWheels() >= 2 },
          { text: 'Add two more Wheels on the FRONT wheel spots.', part: 'wheel', check: () => onCarSpots('wheel', 'wheelF') >= 2 },
          { text: 'Put a Steering Servo on the Steering spot.', part: 'servo', check: () => onCarSpots('servo', 'steer') >= 1 },
          { text: 'Join the servo\'s "link" to both front wheels\' "steer" dots.', check: () => countWires('servo', 'link', 'wheel', 'steer') >= 2 },
          { text: 'Wire a switch (or a Keyboard Key) to the servo\'s "steer L", and another to "steer R".', part: 'key', check: () => inputsWiredTo('servo', 'left') && inputsWiredTo('servo', 'right') },
          { text: 'Plug a Number Dial into the motor driver\'s "A speed" and set it to 5.', part: 'dial', hint: '5 is half speed. 10 is full speed.', check: () => (wired('dial', 'out', 'driver', 'speedA') || wired('dial', 'out', 'driver', 'speedB')) && partsOf('dial').some(d => d.state.value === 5) },
          { text: 'Drag the old two-wheel chassis to the bin.', check: () => !has('chassis2') },
          { text: 'Turn on "A forward" and drive your car! Steer it round the room.', check: () => circuit.comps.some(c => c.type === 'chassisCar' && getRt(c).pose && getRt(c).pose.left > 0) },
        ],
      },
      {
        id: 'accelerator', icon: '🦶', title: 'Add an accelerator pedal', startFrom: 'kitCar',
        intro: 'Make the Space bar work like a car\'s pedal: hold it and the car speeds up to 10, let go and it slows down to a stop. You\'ll build it from a register, an ALU and some gates.',
        steps: [
          { text: 'Add a Keyboard Key, tap it, and press Space. This is your pedal.', part: 'key', hint: 'Tap the keycap without dragging it, then press the Space bar.', check: () => partsOf('key').some(k => k.state.code === 'Space') },
          { text: 'Add a Blinker and tap it until it says "fast". It ticks once for each speed step.', part: 'clock', check: () => partsOf('clock').some(c => c.state.speed === 2) },
          { text: 'Add a Register Chip (it remembers the speed) and an ALU Chip (it does + 1 and − 1).', part: 'register', check: () => has('register') && has('alu') },
          { text: 'Make the speed loop: Register "out" → ALU "A", and ALU "out" → Register "in".', check: () => wired('register', 'out', 'alu', 'a') && wired('alu', 'out', 'register', 'in') },
          { text: 'Add a Number Dial, set it to 1, and wire it into the ALU\'s "B". That\'s the size of each step.', part: 'dial', check: () => dialInto('alu', 'b', 1) },
          { text: 'Add a NOT gate. Wire the Space key into it, and the NOT gate into the ALU\'s "subtract".', part: 'not', hint: 'With the pedal up, the ALU takes 1 away instead of adding it.', check: () => wired('key', 'out', 'not', 'a') && wired('not', 'out', 'alu', 'sub') },
          { text: 'Add two Compare Chips, and wire the Register\'s "out" into the "A" of both.', part: 'compare', check: () => countWires('register', 'out', 'compare', 'a') >= 2 },
          { text: 'Add a Number Dial set to 10 and wire it into the first Compare chip\'s "B". That\'s the top speed. (Leave the second one\'s B empty: that means 0.)', part: 'dial', check: () => dialInto('compare', 'b', 10) },
          { text: 'Add an AND gate for "speed up": the Space key and the first Compare chip\'s "A < B" go into it.', part: 'and', hint: 'Speed up only while the pedal is pressed AND the speed is still below 10.', check: () => wired('key', 'out', 'and') && wired('compare', 'lt', 'and') },
          { text: 'Add an AND gate for "slow down": the NOT gate and the second Compare chip\'s "A > B" go into it.', part: 'and', hint: 'Slow down only while the pedal is up AND the speed is still above 0.', check: () => wired('not', 'out', 'and') && wired('compare', 'gt', 'and') },
          { text: 'Add an OR gate, and wire both of those AND gates into it.', part: 'or', check: () => countWires('and', 'out', 'or') >= 2 },
          { text: 'Add one more AND gate: the OR gate and the Blinker go into it, and its output goes to the Register\'s "store".', part: 'and', hint: 'The register only changes on a tick of the Blinker, and only when it\'s allowed to speed up or slow down.', check: () => wired('or', 'out', 'and') && wired('clock', 'out', 'and') && wired('and', 'out', 'register', 'store') },
          { text: 'Wire the Register\'s "out" to the motor driver\'s "A speed" (it replaces the old speed dial\'s wire).', check: () => wired('register', 'out', 'driver', 'speedA') },
          { text: 'Wire the second Compare chip\'s "A > B" to the motor driver\'s "A fwd", so the car drives whenever the speed is above 0.', hint: 'It replaces the ↑ key\'s wire. You can throw the old speed dial and ↑ key away now.', check: () => wired('compare', 'gt', 'driver', 'fwdA') },
          { text: 'Hold Space and watch the Register count up to 10. The car gets faster!', once: true, check: () => registerAt(10) },
          { text: 'Now let go: the speed counts back down and the car rolls to a stop.', check: () => registerAt(0) && circuit.comps.some(c => c.type === 'chassisCar' && getRt(c).pose && getRt(c).pose.left === 0) },
        ],
      },
      {
        id: 'carBrake', icon: '🛑', title: 'Automatic brakes', startFrom: 'kitCar',
        intro: 'Give the car a distance sensor so it slows down when a wall is getting close, and stops by itself before it crashes, even if you keep holding ↑.',
        steps: [
          { text: 'Put a Distance Sensor on the car\'s Front spot.', part: 'kitDist', hint: 'The Front spot is in the middle of the top row of the car chassis.', check: () => onCarSpots('kitDist', 'front') >= 1 },
          { text: 'Wire the battery pack\'s "logic" dot to the sensor\'s "power" dot.', hint: 'Sensors need power to work. Its "dist" output says how many tiles away the wall in front is.', check: () => wired('kitBattery', 'logic', 'kitDist', 'power') },
          { text: 'STOP ZONE: add a Compare Chip. Wire the sensor\'s "dist" into its "A", and a Number Dial set to 1 into its "B".', part: 'compare', hint: '"A < B" will be ON when the wall is less than 1 tile away.', check: () => wired('kitDist', 'out', 'compare', 'a') && dialInto('compare', 'b', 1) },
          { text: 'Add a NOT gate and wire the Compare chip\'s "A < B" into it. The NOT gate is ON while the wall is NOT too close.', part: 'not', check: () => wired('compare', 'lt', 'not', 'a') },
          { text: 'Add an AND gate. Wire the ↑ key and the NOT gate into it, and the AND gate to the motor driver\'s "A fwd".', part: 'and', hint: 'Now the car only drives when you hold ↑ AND the wall isn\'t too close. The AND gate\'s wire replaces the ↑ key\'s old one.', check: () => wired('key', 'out', 'and') && wired('not', 'out', 'and') && wired('and', 'out', 'driver', 'fwdA') },
          { text: 'Try it! Hold ↑ and drive straight at a wall. The car stops by itself just before it hits.', once: true, hint: 'Keep holding ↑ the whole time: the car still stops.', check: () => upHeldButStopped() && frontDistance() !== null && frontDistance() < 1 },
          { text: 'SLOW ZONE: add another Compare Chip. Wire the sensor\'s "dist" into its "A", and a Number Dial set to 3 into its "B".', part: 'compare', check: () => countWires('kitDist', 'out', 'compare', 'a') >= 2 && dialInto('compare', 'b', 3) },
          { text: 'Add a Number Picker. Wire the car\'s "speed" dial into its "A", and a new Number Dial set to 2 into its "B".', part: 'picker', hint: 'A is the normal speed, B is the slow speed.', check: () => wired('dial', 'out', 'picker', 'a') && dialInto('picker', 'b', 2) },
          { text: 'Wire the slow-zone Compare chip\'s "A < B" into the picker\'s "pick B", and the picker\'s output to the motor driver\'s "A speed".', check: () => wired('compare', 'lt', 'picker', 'pick') && wired('picker', 'out', 'driver', 'speedA') },
          { text: 'Press ↺ Restart in the Arena, then drive at a wall again: the car slows down as it gets close, then stops.', check: () => drivingSlowly() },
        ],
      },
    ],
  },
];

const allProjects = () => HANDBOOK.flatMap(ch => ch.projects);

/* ---------- progress ---------- */

const doneSet = () => { try { return new Set(JSON.parse(localStorage.getItem(HANDBOOK_DONE_KEY)) || []); } catch { return new Set(); } };
function markDone(id) { const d = doneSet(); d.add(id); localStorage.setItem(HANDBOOK_DONE_KEY, JSON.stringify([...d])); }

/* ---------- the guide card ---------- */

const guideEl = document.getElementById('guide');
let guideProject = null, guideFinished = false, showHint = false, achieved = new Set();

function startProject(id) {
  const p = allProjects().find(x => x.id === id);
  if (!p || !confirmDiscard('Start a handbook project')) return;
  // Some projects start from an example and change it; the rest start on an empty board.
  if (p.startFrom) showExample(p.startFrom, { notes: false }); else showCircuit(emptyCircuit());
  startUntitled(p.title);
  tipEl.textContent = p.intro;
  guideProject = p;
  guideFinished = false;
  showHint = false;
  achieved = new Set();
  handbookEl.hidden = true;
  renderGuide();
}

function closeGuide() { guideProject = null; renderGuide(); }

// The step to do now: the first one that isn't done yet (or -1 when all are done).
function currentStep() {
  const steps = guideProject.steps;
  for (let k = 0; k < steps.length; k++) {
    const once = steps[k].once || k === steps.length - 1;
    if (once && achieved.has(k)) continue;
    let ok = false;
    try { ok = !!steps[k].check(); } catch { ok = false; }
    if (!ok) return k;
    if (once) achieved.add(k);
  }
  return -1;
}

let lastGuideHtml = '';
function renderGuide() {
  document.querySelectorAll('.pal-item.hb-glow').forEach(el => el.classList.remove('hb-glow'));
  if (!guideProject) { guideEl.hidden = true; lastGuideHtml = ''; return; }
  guideEl.hidden = false;
  const p = guideProject, at = currentStep();
  if (at === -1 && !guideFinished) { guideFinished = true; markDone(p.id); }
  if (at !== -1) guideFinished = false;
  const step = at >= 0 ? p.steps[at] : null;
  if (step?.part) document.querySelectorAll(`.pal-item[data-type="${step.part}"]`).forEach(el => el.classList.add('hb-glow'));
  const list = p.steps.map((s, k) => {
    const state = at === -1 || k < at ? 'done' : k === at ? 'now' : 'later';
    return `<li class="g-step ${state}"><span class="g-tick">${state === 'done' ? '✓' : k + 1}</span><span>${esc(s.text)}</span></li>`;
  }).join('');
  const next = allProjects()[allProjects().indexOf(p) + 1];
  let html = `<div class="g-head"><span class="g-icon">${p.icon}</span><span class="g-title">${esc(p.title)}</span>` +
    `<button class="g-close" data-gclose title="Stop following this project">✕</button></div><ol class="g-steps">${list}</ol>`;
  if (step?.hint) html += showHint ? `<div class="g-hint">💡 ${esc(step.hint)}</div>` : `<button class="chip g-hintbtn" data-ghint>💡 Hint</button>`;
  if (at === -1) {
    html += `<div class="g-done">🎉 You built it!</div>` +
      (next ? `<button class="chip primary" data-gnext="${next.id}">Next: ${next.icon} ${esc(next.title)}</button>` : `<div class="g-hint">That's the whole handbook. Amazing!</div>`);
  }
  if (html !== lastGuideHtml) { guideEl.innerHTML = html; lastGuideHtml = html; }
}

let lastStepIndex = null;
setInterval(() => {
  if (!guideProject) return;
  const at = currentStep();
  if (at !== lastStepIndex) { showHint = false; lastStepIndex = at; }
  renderGuide();
}, 300);

guideEl.addEventListener('click', e => {
  if (e.target.closest('[data-gclose]')) closeGuide();
  else if (e.target.closest('[data-ghint]')) { showHint = true; renderGuide(); }
  else { const n = e.target.closest('[data-gnext]'); if (n) startProject(n.dataset.gnext); }
});

/* ---------- the handbook itself ---------- */

const handbookEl = document.getElementById('handbook');

function renderHandbook() {
  const done = doneSet(), total = allProjects().length;
  let html = `<div class="proj-title">📖 Handbook <span class="hb-count">${[...done].filter(id => allProjects().some(p => p.id === id)).length} of ${total} built</span></div>`;
  for (const ch of HANDBOOK) {
    html += `<div class="hb-chapter">${esc(ch.chapter)}</div><div class="hb-grid">`;
    for (const p of ch.projects) {
      html += `<button class="hb-card${done.has(p.id) ? ' done' : ''}" data-hb="${p.id}"><span class="hb-icon">${p.icon}</span>` +
        `<span class="hb-name">${esc(p.title)}</span><span class="hb-intro">${esc(p.intro)}</span>${done.has(p.id) ? '<span class="hb-tick">✓ built</span>' : ''}</button>`;
    }
    html += '</div>';
  }
  handbookEl.innerHTML = html;
}

document.getElementById('handbookBtn').addEventListener('click', e => {
  e.stopPropagation();
  handbookEl.hidden = !handbookEl.hidden;
  if (!handbookEl.hidden) {
    renderHandbook();
    document.getElementById('projects').hidden = true;
    document.getElementById('myProjects').hidden = true;
  }
});
handbookEl.addEventListener('click', e => { const c = e.target.closest('[data-hb]'); if (c) startProject(c.dataset.hb); });
document.addEventListener('pointerdown', e => {
  if (!handbookEl.hidden && !e.target.closest('#handbook, #handbookBtn')) handbookEl.hidden = true;
});
