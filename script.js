/**
 * Quantum Calc - Advanced Scientific Calculator
 * Clean, modular, vanilla JavaScript mathematical parser & interface logic.
 */

// --- STATE MANAGEMENT ---
let expression = ''; // Raw expression string as typed/displayed
let lastResult = null; // Result of the last calculation
let memoryValue = 0; // Value stored in memory (MS, M+, M-)
let isMemorySet = false; // Is memory active
let isDegreeMode = true; // Angle mode: true = DEG, false = RAD
let soundEnabled = true; // Button click sounds
let currentTheme = 'dark'; // Theme state
let history = []; // Calculation history array
let isShowingResult = false; // True if display is currently showing a final result

// --- AUDIO FEEDBACK SYNTHESIZER ---
let audioCtx = null;

function playClickSound() {
  if (!soundEnabled) return;
  try {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }

    // Create synthesizer nodes for a clean click
    const osc = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();

    osc.connect(gainNode);
    gainNode.connect(audioCtx.destination);

    osc.type = 'sine';
    // Frequency slide: 1200Hz down to 200Hz for a crisp snap
    osc.frequency.setValueAtTime(1200, audioCtx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(200, audioCtx.currentTime + 0.04);

    gainNode.gain.setValueAtTime(0.06, audioCtx.currentTime);
    gainNode.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.04);

    osc.start(audioCtx.currentTime);
    osc.stop(audioCtx.currentTime + 0.04);
  } catch (err) {
    console.warn("Audio feedback initialization failed:", err);
  }
}

// --- SHUNTING-YARD MATHEMATICAL PARSER ---

// Operator Precedence and Associativity Table
const OP_INFO = {
  '+': { precedence: 2, associativity: 'L' },
  '-': { precedence: 2, associativity: 'L' },
  '×': { precedence: 3, associativity: 'L' },
  '÷': { precedence: 3, associativity: 'L' },
  'mod': { precedence: 3, associativity: 'L' },
  'NEG': { precedence: 4, associativity: 'R' }, // Unary negation
  '^': { precedence: 5, associativity: 'R' },
  '%': { precedence: 6, associativity: 'L', postfix: true },
  '!': { precedence: 6, associativity: 'L', postfix: true },
  '²': { precedence: 6, associativity: 'L', postfix: true },
  '³': { precedence: 6, associativity: 'L', postfix: true }
};

// Factorial calculation helper
function factorial(n) {
  if (n < 0) return NaN;
  if (n === 0 || n === 1) return 1;
  if (!Number.isInteger(n)) return NaN;
  if (n > 170) return Infinity; // Overflow boundary for JavaScript floats
  let res = 1;
  for (let i = 2; i <= n; i++) {
    res *= i;
  }
  return res;
}

// Lexer: Tokenize the mathematical string
function tokenize(str) {
  const tokens = [];
  let i = 0;

  const functions = ['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'log', 'ln', 'abs', 'sqrt', 'cbrt', 'recip', '√', '³√'];
  const operators = ['+', '-', '×', '÷', '^', 'mod', '%', '!', '²', '³', '(', ')'];
  const constants = ['π', 'e', 'rand'];

  function matchPrefix(arr) {
    for (let prefix of arr) {
      if (str.startsWith(prefix, i)) {
        return prefix;
      }
    }
    return null;
  }

  while (i < str.length) {
    let char = str[i];

    // Skip spaces
    if (/\s/.test(char)) {
      i++;
      continue;
    }

    // 1. Matches float/int numbers including exponential notation (e.g. 1.2E-3)
    let numMatch = str.slice(i).match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
    if (numMatch && numMatch[0] !== '') {
      let val = numMatch[0];
      tokens.push({ type: 'NUMBER', value: parseFloat(val), raw: val });
      i += val.length;
      continue;
    }

    // 2. Match scientific functions
    let fnName = matchPrefix(functions);
    if (fnName) {
      // Map display symbols to standard math strings
      let canonicalName = fnName;
      if (fnName === '√') canonicalName = 'sqrt';
      if (fnName === '³√') canonicalName = 'cbrt';
      tokens.push({ type: 'FUNCTION', value: canonicalName });
      i += fnName.length;
      continue;
    }

    // 3. Match constants
    let constName = matchPrefix(constants);
    if (constName) {
      tokens.push({ type: 'CONSTANT', value: constName });
      i += constName.length;
      continue;
    }

    // 4. Match standard operators
    let opName = matchPrefix(operators);
    if (opName) {
      tokens.push({ type: 'OPERATOR', value: opName });
      i += opName.length;
      continue;
    }

    throw new Error(`Invalid symbol '${char}'`);
  }

  return tokens;
}

// Automatically inserts multiplication operators (e.g., 2π -> 2×π, 3(4) -> 3×(4), sin(30)cos(30) -> sin(30)×cos(30))
function insertImplicitMultiplication(tokens) {
  const result = [];

  function isOperandEnd(token) {
    if (!token) return false;
    return token.type === 'NUMBER' ||
      token.type === 'CONSTANT' ||
      (token.type === 'OPERATOR' && (token.value === ')' || token.value === '%' || token.value === '!' || token.value === '²' || token.value === '³'));
  }

  function isOperandStart(token) {
    if (!token) return false;
    return token.type === 'NUMBER' ||
      token.type === 'CONSTANT' ||
      token.type === 'FUNCTION' ||
      (token.type === 'OPERATOR' && token.value === '(');
  }

  for (let i = 0; i < tokens.length; i++) {
    if (i > 0) {
      let prev = tokens[i - 1];
      let curr = tokens[i];

      if (isOperandEnd(prev) && isOperandStart(curr)) {
        // Prevent inserting operator between two adjacent raw numbers (redundant, should be single number)
        if (!(prev.type === 'NUMBER' && curr.type === 'NUMBER')) {
          result.push({ type: 'OPERATOR', value: '×' });
        }
      }
    }
    result.push(tokens[i]);
  }
  return result;
}

// Convert unary '-' to 'NEG' to differentiate it from binary subtraction
function markUnaryOperators(tokens) {
  for (let i = 0; i < tokens.length; i++) {
    let curr = tokens[i];
    if (curr.type === 'OPERATOR' && curr.value === '-') {
      let isUnary = false;
      if (i === 0) {
        isUnary = true;
      } else {
        let prev = tokens[i - 1];
        if (prev.type === 'FUNCTION') {
          isUnary = true;
        } else if (prev.type === 'OPERATOR') {
          // It's unary if previous is not a closing parenthesis or postfix operator
          if (prev.value !== ')' && prev.value !== '%' && prev.value !== '!' && prev.value !== '²' && prev.value !== '³') {
            isUnary = true;
          }
        }
      }
      if (isUnary) {
        curr.value = 'NEG';
      }
    }
  }
  return tokens;
}

// Shunting-Yard Algorithm to translate Infix expression tokens to Postfix (RPN)
function infixToPostfix(tokens) {
  const outputQueue = [];
  const operatorStack = [];

  for (let token of tokens) {
    if (token.type === 'NUMBER' || token.type === 'CONSTANT') {
      outputQueue.push(token);
    } else if (token.type === 'FUNCTION') {
      operatorStack.push(token);
    } else if (token.type === 'OPERATOR') {
      let val = token.value;

      if (val === '(') {
        operatorStack.push(token);
      } else if (val === ')') {
        let poppedMatch = false;
        while (operatorStack.length > 0) {
          let top = operatorStack[operatorStack.length - 1];
          if (top.type === 'OPERATOR' && top.value === '(') {
            operatorStack.pop();
            poppedMatch = true;
            break;
          } else {
            outputQueue.push(operatorStack.pop());
          }
        }
        if (!poppedMatch) {
          throw new Error('Mismatched parenthesis');
        }

        // If a function sits directly under the parenthesis on stack, pop it onto output
        if (operatorStack.length > 0 && operatorStack[operatorStack.length - 1].type === 'FUNCTION') {
          outputQueue.push(operatorStack.pop());
        }
      } else {
        // Evaluate operator precedence
        let currOp = OP_INFO[val];
        if (!currOp) throw new Error(`Unknown operator: ${val}`);

        while (operatorStack.length > 0) {
          let topToken = operatorStack[operatorStack.length - 1];

          if (topToken.type === 'OPERATOR' && topToken.value === '(') {
            break;
          }

          if (topToken.type === 'FUNCTION') {
            outputQueue.push(operatorStack.pop());
            continue;
          }

          if (topToken.type === 'OPERATOR') {
            let topOp = OP_INFO[topToken.value];
            if (topOp) {
              if (
                (currOp.associativity === 'L' && currOp.precedence <= topOp.precedence) ||
                (currOp.associativity === 'R' && currOp.precedence < topOp.precedence)
              ) {
                outputQueue.push(operatorStack.pop());
                continue;
              }
            }
          }
          break;
        }
        operatorStack.push(token);
      }
    }
  }

  while (operatorStack.length > 0) {
    let topToken = operatorStack[operatorStack.length - 1];
    if (topToken.type === 'OPERATOR' && (topToken.value === '(' || topToken.value === ')')) {
      throw new Error('Mismatched parenthesis');
    }
    outputQueue.push(operatorStack.pop());
  }

  return outputQueue;
}

// Evaluate Postfix (Reverse Polish Notation) expressions
function evaluatePostfix(postfix, isDegreeMode) {
  const stack = [];

  for (let token of postfix) {
    if (token.type === 'NUMBER') {
      stack.push(token.value);
    } else if (token.type === 'CONSTANT') {
      if (token.value === 'π') {
        stack.push(Math.PI);
      } else if (token.value === 'e') {
        stack.push(Math.E);
      } else if (token.value === 'rand') {
        stack.push(Math.random());
      }
    } else if (token.type === 'FUNCTION') {
      if (stack.length < 1) throw new Error('Malformed expression');
      let arg = stack.pop();
      let res;

      switch (token.value) {
        case 'sin':
          res = Math.sin(isDegreeMode ? (arg * Math.PI / 180) : arg);
          break;
        case 'cos':
          res = Math.cos(isDegreeMode ? (arg * Math.PI / 180) : arg);
          break;
        case 'tan':
          res = Math.tan(isDegreeMode ? (arg * Math.PI / 180) : arg);
          // Handle asymptotes elegantly (e.g. tan(90) is undefined/Infinity)
          if (isDegreeMode && Math.abs(arg % 180) === 90) {
            throw new Error('Undefined');
          }
          break;
        case 'asin':
          if (arg < -1 || arg > 1) throw new Error('Out of domain');
          res = Math.asin(arg);
          if (isDegreeMode) res = res * 180 / Math.PI;
          break;
        case 'acos':
          if (arg < -1 || arg > 1) throw new Error('Out of domain');
          res = Math.acos(arg);
          if (isDegreeMode) res = res * 180 / Math.PI;
          break;
        case 'atan':
          res = Math.atan(arg);
          if (isDegreeMode) res = res * 180 / Math.PI;
          break;
        case 'log':
          if (arg <= 0) throw new Error('Out of domain');
          res = Math.log10(arg);
          break;
        case 'ln':
          if (arg <= 0) throw new Error('Out of domain');
          res = Math.log(arg);
          break;
        case 'sqrt':
          if (arg < 0) throw new Error('Out of domain');
          res = Math.sqrt(arg);
          break;
        case 'cbrt':
          res = Math.cbrt(arg);
          break;
        case 'abs':
          res = Math.abs(arg);
          break;
        case 'recip':
          if (arg === 0) throw new Error('Division by zero');
          res = 1 / arg;
          break;
        default:
          throw new Error(`Unknown function: ${token.value}`);
      }

      if (Number.isNaN(res)) throw new Error('Math Error');
      stack.push(res);
    } else if (token.type === 'OPERATOR') {
      let val = token.value;

      if (OP_INFO[val] && OP_INFO[val].postfix) {
        // Unary Postfix operations
        if (stack.length < 1) throw new Error('Malformed expression');
        let arg = stack.pop();
        let res;
        switch (val) {
          case '%':
            res = arg / 100;
            break;
          case '!':
            res = factorial(arg);
            break;
          case '²':
            res = Math.pow(arg, 2);
            break;
          case '³':
            res = Math.pow(arg, 3);
            break;
        }
        if (Number.isNaN(res)) throw new Error('Math Error');
        stack.push(res);
      } else if (val === 'NEG') {
        // Unary Negation
        if (stack.length < 1) throw new Error('Malformed expression');
        let arg = stack.pop();
        stack.push(-arg);
      } else {
        // Binary Infix operations
        if (stack.length < 2) throw new Error('Malformed expression');
        let right = stack.pop();
        let left = stack.pop();
        let res;
        switch (val) {
          case '+':
            res = left + right;
            break;
          case '-':
            res = left - right;
            break;
          case '×':
            res = left * right;
            break;
          case '÷':
            if (right === 0) throw new Error('Division by zero');
            res = left / right;
            break;
          case '^':
            // Correct handling for negative numbers to power (like (-2)^3)
            res = Math.pow(left, right);
            break;
          case 'mod':
            if (right === 0) throw new Error('Division by zero');
            res = left % right;
            break;
          default:
            throw new Error(`Unknown operator: ${val}`);
        }
        if (Number.isNaN(res)) throw new Error('Math Error');
        stack.push(res);
      }
    }
  }

  if (stack.length !== 1) throw new Error('Malformed expression');
  return stack[0];
}

// Main execution entrypoint for equations
function calculateExpression(exprString, isDegreeMode) {
  let cleaned = exprString.trim();
  if (cleaned === '') return 0;

  // Smart-balance incomplete parentheses (user typed e.g. "sin(30" but didn't close it)
  let openCount = 0;
  let closeCount = 0;
  for (let ch of cleaned) {
    if (ch === '(') openCount++;
    if (ch === ')') closeCount++;
  }
  while (openCount > closeCount) {
    cleaned += ')';
    closeCount++;
  }

  const tokens = tokenize(cleaned);
  const implicitTokens = insertImplicitMultiplication(tokens);
  const withUnaryTokens = markUnaryOperators(implicitTokens);
  const postfix = infixToPostfix(withUnaryTokens);
  return evaluatePostfix(postfix, isDegreeMode);
}

// Formatter to print human-friendly outputs (truncates float inaccuracies)
function formatResult(val) {
  if (val === Infinity) return 'Infinity';
  if (val === -Infinity) return '-Infinity';
  if (Number.isNaN(val)) return 'NaN';

  // Format very large or very small numbers using scientific notation
  const absVal = Math.abs(val);
  if (val !== 0 && (absVal >= 1e12 || absVal < 1e-9)) {
    return val.toExponential(8).replace(/e\+?/, 'e');
  }

  // Standard rounding to handle JavaScript float precision bugs (e.g. 0.1 + 0.2 = 0.300000004)
  let formatted = parseFloat(val.toFixed(10)).toString();
  return formatted;
}

// --- CORE INTERFACE CONTROLLERS ---

const formulaDisplay = document.getElementById('formula-display');
const mainDisplay = document.getElementById('main-display');
const angleToggleBtn = document.getElementById('angle-toggle');
const indicatorAngle = document.getElementById('indicator-angle');
const indicatorMemory = document.getElementById('indicator-memory');
const soundToggleBtn = document.getElementById('sound-toggle');
const themeToggleBtn = document.getElementById('theme-toggle');
const historyToggleBtn = document.getElementById('history-toggle');
const historyDrawer = document.getElementById('history-drawer');
const closeHistoryBtn = document.getElementById('close-history');
const historyList = document.getElementById('history-list');
const clearHistoryBtn = document.getElementById('clear-history-btn');
const copyBtn = document.getElementById('copy-btn');
const copyTooltip = copyBtn.querySelector('.copy-tooltip');

// Display updates
function updateDisplay() {
  formulaDisplay.textContent = expression;

  // Try real-time evaluation preview for active typing expressions
  if (expression.trim() === '') {
    mainDisplay.textContent = '0';
    mainDisplay.classList.remove('preview-mode');
  } else if (isShowingResult) {
    // If equals is pressed, lastResult is active
    mainDisplay.textContent = formatResult(lastResult);
    mainDisplay.classList.remove('preview-mode');
  } else {
    // Show real-time calculations as user is typing
    try {
      let previewResult = calculateExpression(expression, isDegreeMode);
      mainDisplay.textContent = formatResult(previewResult);
      mainDisplay.classList.add('preview-mode');
    } catch (e) {
      // If incomplete expression, keep showing the formula but keep result quiet
      // We don't display errors in real time to avoid jarring UX
    }
  }

  // Auto-scroll display elements to the right to keep recent keystrokes visible
  formulaDisplay.scrollLeft = formulaDisplay.scrollWidth;
  mainDisplay.scrollLeft = mainDisplay.scrollWidth;
}

// Keypad input handlers
function inputChar(char) {
  playClickSound();

  // If we just got a result and start typing a digit, clear the expression first
  if (isShowingResult && /^\d|\.|π|e|rand/.test(char)) {
    expression = '';
  }
  isShowingResult = false;

  // Expression layout rules
  const lastChar = expression.slice(-1);
  const basicOps = ['+', '-', '×', '÷', '^', 'mod'];

  // Avoid duplicating decimal points in the same number token
  if (char === '.') {
    // Find the last number being typed
    const numRegex = /(?:\d+\.?\d*|\.\d*)$/;
    const lastNumMatch = expression.match(numRegex);
    if (lastNumMatch && lastNumMatch[0].includes('.')) {
      return; // Already contains a decimal, ignore
    }
  }

  // If typing consecutive operators, replace the last binary operator
  if (basicOps.includes(char) && basicOps.includes(lastChar)) {
    // Exception: Allow subtraction for unary negative numbers after multiplication/division etc.
    if (char === '-' && (lastChar === '×' || lastChar === '÷' || lastChar === '^')) {
      // Proceed to append unary negative sign
    } else {
      // Replace last operator
      expression = expression.slice(0, -1);
    }
  }

  // Prevent leading zeros like "05" (turn it into "5")
  if (char >= '0' && char <= '9' && expression === '0') {
    expression = char;
  } else {
    expression += char;
  }

  updateDisplay();
}

function handleBackspace() {
  playClickSound();
  if (isShowingResult) {
    expression = '';
    isShowingResult = false;
    updateDisplay();
    return;
  }

  // Slices entire function name when deleting function parenthesis
  const functionsList = ['sin(', 'cos(', 'tan(', 'asin(', 'acos(', 'atan(', 'log(', 'ln(', 'abs(', 'sqrt(', 'cbrt(', 'recip('];
  let deletedFunc = false;

  for (let fn of functionsList) {
    if (expression.endsWith(fn)) {
      expression = expression.slice(0, -fn.length);
      deletedFunc = true;
      break;
    }
  }

  if (!deletedFunc) {
    expression = expression.slice(0, -1);
  }

  updateDisplay();
}

function handleClearEntry() {
  playClickSound();
  expression = '';
  isShowingResult = false;
  updateDisplay();
}

function handleAllClear() {
  playClickSound();
  expression = '';
  lastResult = null;
  isShowingResult = false;
  updateDisplay();
}

function handleNegation() {
  playClickSound();

  // Wrap trailing number in (-x) or toggle if already wrapped
  const wrappedRegex = /\(-\d+(\.\d+)?([eE][+-]?\d+)?\)$/;
  const unwrappedRegex = /\d+(\.\d+)?([eE][+-]?\d+)?$/;
  const constantRegex = /[πe]$/;
  const parenthesizedRegex = /\(([^()]+)\)$/;

  if (wrappedRegex.test(expression)) {
    expression = expression.replace(wrappedRegex, (match) => {
      return match.slice(2, -1); // Strip "(-" and ")"
    });
  } else if (unwrappedRegex.test(expression)) {
    expression = expression.replace(unwrappedRegex, (match) => {
      return `(-${match})`;
    });
  } else if (constantRegex.test(expression)) {
    expression = expression.replace(constantRegex, (match) => {
      return `(-${match})`;
    });
  } else {
    expression += '(-';
  }

  updateDisplay();
}

function handleAction(action) {
  playClickSound();
  const lastChar = expression.slice(-1);
  const canAppendPostfix = /\d|π|e|rand|\)/.test(lastChar);

  switch (action) {
    case 'square':
      if (canAppendPostfix) expression += '²';
      break;
    case 'cube':
      if (canAppendPostfix) expression += '³';
      break;
    case 'fact':
      if (canAppendPostfix) expression += '!';
      break;
    case 'recip':
      // Smart reciprocal application
      const numberRegex = /(?:\d+(\.\d+)?([eE][+-]?\d+)?|[πe]|\([^)]+\))$/;
      if (numberRegex.test(expression)) {
        expression = expression.replace(numberRegex, (match) => `recip(${match})`);
      } else {
        expression += 'recip(';
      }
      break;
  }

  updateDisplay();
}

// Compute the equation
function handleEvaluate() {
  playClickSound();
  if (expression.trim() === '') return;

  try {
    const rawResult = calculateExpression(expression, isDegreeMode);
    lastResult = rawResult;
    isShowingResult = true;

    // Add record to history array and persist in localStorage
    saveHistoryItem(expression, formatResult(lastResult));

    // Lock expression result to main display
    updateDisplay();
  } catch (err) {
    // Show evaluation error clearly to the user
    mainDisplay.textContent = err.message || 'Error';
    mainDisplay.classList.remove('preview-mode');
    isShowingResult = true;
  }
}

// --- MEMORY SYSTEM CONTROLLERS ---

function handleMemory(op) {
  playClickSound();
  let currentVal = 0;

  // Fetch current value of screen to apply memory function
  try {
    if (isShowingResult && lastResult !== null) {
      currentVal = lastResult;
    } else if (expression.trim() !== '') {
      currentVal = calculateExpression(expression, isDegreeMode);
    }
  } catch (e) {
    showToast('Calculation error: cannot store memory');
    return;
  }

  switch (op) {
    case 'MC':
      memoryValue = 0;
      isMemorySet = false;
      indicatorMemory.classList.add('hidden');
      showToast('Memory Cleared (MC)');
      break;
    case 'MR':
      if (isMemorySet) {
        inputChar(formatResult(memoryValue));
        showToast('Memory Recalled (MR)');
      } else {
        showToast('Memory is empty');
      }
      break;
    case 'M+':
      memoryValue += currentVal;
      isMemorySet = true;
      indicatorMemory.classList.remove('hidden');
      showToast(`Added to Memory: +${formatResult(currentVal)}`);
      break;
    case 'M-':
      memoryValue -= currentVal;
      isMemorySet = true;
      indicatorMemory.classList.remove('hidden');
      showToast(`Subtracted from Memory: -${formatResult(currentVal)}`);
      break;
    case 'MS':
      memoryValue = currentVal;
      isMemorySet = true;
      indicatorMemory.classList.remove('hidden');
      showToast(`Stored in Memory: ${formatResult(currentVal)}`);
      break;
  }
}

// --- ANGLE TOGGLE ---
function toggleAngleMode() {
  playClickSound();
  isDegreeMode = !isDegreeMode;

  const degLbl = angleToggleBtn.querySelector('.deg-label');
  const radLbl = angleToggleBtn.querySelector('.rad-label');

  if (isDegreeMode) {
    degLbl.classList.add('active');
    radLbl.classList.remove('active');
    indicatorAngle.textContent = 'DEG';
  } else {
    degLbl.classList.remove('active');
    radLbl.classList.add('active');
    indicatorAngle.textContent = 'RAD';
  }

  localStorage.setItem('quantumCalc_angleMode', isDegreeMode ? 'DEG' : 'RAD');
  updateDisplay();
}

// --- THEME TOGGLER ---
function toggleTheme() {
  playClickSound();
  const sunIcon = themeToggleBtn.querySelector('.icon-sun');
  const moonIcon = themeToggleBtn.querySelector('.icon-moon');

  currentTheme = currentTheme === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', currentTheme);
  localStorage.setItem('quantumCalc_theme', currentTheme);

  if (currentTheme === 'dark') {
    sunIcon.classList.add('hidden');
    moonIcon.classList.remove('hidden');
  } else {
    sunIcon.classList.remove('hidden');
    moonIcon.classList.add('hidden');
  }
}

// --- SOUND TOGGLE ---
function toggleSound() {
  soundEnabled = !soundEnabled;
  playClickSound(); // Play test tone if sound turned on

  const soundOnIcon = soundToggleBtn.querySelector('.icon-sound-on');
  const soundOffIcon = soundToggleBtn.querySelector('.icon-sound-off');

  if (soundEnabled) {
    soundOnIcon.classList.remove('hidden');
    soundOffIcon.classList.add('hidden');
    showToast('Sound feedback enabled');
  } else {
    soundOnIcon.classList.add('hidden');
    soundOffIcon.classList.remove('hidden');
    showToast('Sound feedback muted');
  }

  localStorage.setItem('quantumCalc_sound', soundEnabled ? 'on' : 'off');
}

// --- HISTORY LOGS SYSTEM ---

function loadHistory() {
  const stored = localStorage.getItem('quantumCalc_history');
  if (stored) {
    try {
      history = JSON.parse(stored);
      renderHistory();
    } catch (e) {
      history = [];
    }
  }
}

function saveHistoryItem(expr, res) {
  // Push item to the front of history
  history.unshift({ expr, res });
  // Limit memory history to 30 items
  if (history.length > 30) {
    history.pop();
  }
  localStorage.setItem('quantumCalc_history', JSON.stringify(history));
  renderHistory();
}

function renderHistory() {
  historyList.innerHTML = '';

  if (history.length === 0) {
    historyList.innerHTML = '<div class="empty-history-msg">No calculations yet</div>';
    return;
  }

  history.forEach((item, index) => {
    const div = document.createElement('div');
    div.className = 'history-item';
    div.setAttribute('role', 'button');
    div.setAttribute('tabindex', '0');
    div.innerHTML = `
      <span class="hist-expr">${item.expr} =</span>
      <span class="hist-res">${item.res}</span>
    `;

    // Clicking history item restores the equation to screen
    div.addEventListener('click', () => {
      playClickSound();
      expression = item.expr;
      lastResult = parseFloat(item.res.replace(/[^\d.eE+-]/g, '')) || item.res;
      isShowingResult = true;
      updateDisplay();
      closeHistoryDrawer();
    });

    historyList.appendChild(div);
  });
}

function clearHistory() {
  playClickSound();
  history = [];
  localStorage.removeItem('quantumCalc_history');
  renderHistory();
  showToast('History Cleared');
}

function openHistoryDrawer() {
  playClickSound();
  historyDrawer.classList.add('open');
}

function closeHistoryDrawer() {
  playClickSound();
  historyDrawer.classList.remove('open');
}

// --- TOAST NOTIFICATIONS ---
function showToast(message) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;

  container.appendChild(toast);

  setTimeout(() => {
    toast.remove();
  }, 2400);
}

// --- CLIPBOARD ACTION ---
function copyToClipboard() {
  playClickSound();
  const resText = mainDisplay.textContent;

  if (!resText || resText === '0' || resText === 'Error') {
    showToast('Nothing to copy');
    return;
  }

  function onCopySuccess() {
    copyTooltip.classList.add('show');
    showToast('Result copied to clipboard!');
    setTimeout(() => {
      copyTooltip.classList.remove('show');
    }, 1500);
  }

  function fallbackCopy(text) {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const successful = document.execCommand('copy');
      document.body.removeChild(textarea);
      if (successful) {
        onCopySuccess();
      } else {
        showToast('Copy failed');
      }
    } catch (err) {
      showToast('Copy failed');
    }
  }

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(resText).then(() => {
      onCopySuccess();
    }).catch(() => {
      fallbackCopy(resText);
    });
  } else {
    fallbackCopy(resText);
  }
}

// --- INTERACTIVE MOBILE TABS ---
function setupMobileTabs() {
  const basicTab = document.getElementById('tab-basic');
  const sciTab = document.getElementById('tab-scientific');
  const basicKeypad = document.getElementById('basic-keypad');
  const sciKeypad = document.getElementById('scientific-keypad');

  basicTab.addEventListener('click', () => {
    playClickSound();
    basicTab.classList.add('active');
    sciTab.classList.remove('active');
    basicKeypad.classList.remove('hidden-mobile');
    sciKeypad.classList.add('hidden-mobile');
  });

  sciTab.addEventListener('click', () => {
    playClickSound();
    sciTab.classList.add('active');
    basicTab.classList.remove('active');
    sciKeypad.classList.remove('hidden-mobile');
    basicKeypad.classList.add('hidden-mobile');
  });
}

// --- INITIALIZE SETTINGS FROM STORAGE ---
function initSavedSettings() {
  // Theme
  const savedTheme = localStorage.getItem('quantumCalc_theme');
  if (savedTheme) {
    currentTheme = savedTheme;
    document.documentElement.setAttribute('data-theme', currentTheme);
    const sunIcon = themeToggleBtn.querySelector('.icon-sun');
    const moonIcon = themeToggleBtn.querySelector('.icon-moon');
    if (currentTheme === 'dark') {
      sunIcon.classList.add('hidden');
      moonIcon.classList.remove('hidden');
    } else {
      sunIcon.classList.remove('hidden');
      moonIcon.classList.add('hidden');
    }
  }

  // Angle
  const savedAngle = localStorage.getItem('quantumCalc_angleMode');
  if (savedAngle) {
    isDegreeMode = savedAngle === 'DEG';
    const degLbl = angleToggleBtn.querySelector('.deg-label');
    const radLbl = angleToggleBtn.querySelector('.rad-label');
    if (isDegreeMode) {
      degLbl.classList.add('active');
      radLbl.classList.remove('active');
      indicatorAngle.textContent = 'DEG';
    } else {
      degLbl.classList.remove('active');
      radLbl.classList.add('active');
      indicatorAngle.textContent = 'RAD';
    }
  }

  // Sound
  const savedSound = localStorage.getItem('quantumCalc_sound');
  if (savedSound) {
    soundEnabled = savedSound === 'on';
    const soundOnIcon = soundToggleBtn.querySelector('.icon-sound-on');
    const soundOffIcon = soundToggleBtn.querySelector('.icon-sound-off');
    if (soundEnabled) {
      soundOnIcon.classList.remove('hidden');
      soundOffIcon.classList.add('hidden');
    } else {
      soundOnIcon.classList.add('hidden');
      soundOffIcon.classList.remove('hidden');
    }
  }

  loadHistory();
}

// --- PHYSICAL KEYBOARD MAPPING CONTROLLER ---
function initKeyboardMapping() {
  document.addEventListener('keydown', (e) => {
    // If drawer is active, ignore keyboard inputs unless Escape is pressed
    if (historyDrawer.classList.contains('open') && e.key !== 'Escape') {
      return;
    }

    // Ignore if user is writing in a form (if any existed, but good practice)
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') {
      return;
    }

    let key = e.key;

    // Direct matches
    if (key >= '0' && key <= '9') {
      inputChar(key);
      highlightBtnBySelector(`.num-btn[data-val="${key}"]`);
    } else if (key === '.') {
      inputChar('.');
      highlightBtnBySelector(`.num-btn[data-val="."]`);
    } else if (key === '+') {
      inputChar('+');
      highlightBtnBySelector(`.operator-btn[data-val="+"]`);
    } else if (key === '-') {
      inputChar('-');
      highlightBtnBySelector(`.operator-btn[data-val="-"]`);
    } else if (key === '*') {
      e.preventDefault();
      inputChar('×');
      highlightBtnBySelector(`.operator-btn[data-val="×"]`);
    } else if (key === '/') {
      e.preventDefault();
      inputChar('÷');
      highlightBtnBySelector(`.operator-btn[data-val="÷"]`);
    } else if (key === '%') {
      inputChar('%');
      highlightBtnBySelector(`.operator-btn[data-val="%"]`);
    } else if (key === '^') {
      inputChar('^');
      highlightBtnBySelector(`.sci-btn[data-val="^"]`);
    } else if (key === '(') {
      inputChar('(');
      highlightBtnBySelector(`.sci-btn[data-val="("]`);
    } else if (key === ')') {
      inputChar(')');
      highlightBtnBySelector(`.sci-btn[data-val=")"]`);
    } else if (key === 'Enter' || key === '=') {
      e.preventDefault();
      handleEvaluate();
      highlightBtnBySelector(`.equals-btn`);
    } else if (key === 'Backspace') {
      e.preventDefault();
      handleBackspace();
      highlightBtnBySelector(`.backspace-btn`);
    } else if (key === 'Escape') {
      e.preventDefault();
      handleAllClear();
      highlightBtnBySelector(`.ac-btn`);
    } else if (key.toLowerCase() === 'c') {
      handleClearEntry();
      highlightBtnBySelector(`.c-btn`);
    }

    // Letter hotkeys for scientific modes
    else if (key.toLowerCase() === 's') {
      inputChar('sin(');
      highlightBtnBySelector(`.sci-btn[data-val="sin("]`);
    } else if (key.toLowerCase() === 'o') {
      inputChar('cos(');
      highlightBtnBySelector(`.sci-btn[data-val="cos("]`);
    } else if (key.toLowerCase() === 't') {
      inputChar('tan(');
      highlightBtnBySelector(`.sci-btn[data-val="tan("]`);
    } else if (key.toLowerCase() === 'l') {
      inputChar('log(');
      highlightBtnBySelector(`.sci-btn[data-val="log("]`);
    } else if (key.toLowerCase() === 'n') {
      inputChar('ln(');
      highlightBtnBySelector(`.sci-btn[data-val="ln("]`);
    } else if (key.toLowerCase() === 'p') {
      inputChar('π');
      highlightBtnBySelector(`.sci-btn[data-val="π"]`);
    } else if (key.toLowerCase() === 'e') {
      inputChar('e');
      highlightBtnBySelector(`.sci-btn[data-val="e"]`);
    } else if (key.toLowerCase() === 'r') {
      inputChar('√(');
      highlightBtnBySelector(`.sci-btn[data-val="√("]`);
    }
  });
}

// Accessibility helper: Flashes the visual key when typed via physical keyboard
function highlightBtnBySelector(selector) {
  const btn = document.querySelector(selector);
  if (btn) {
    btn.classList.add('clicked');
    btn.classList.add('active'); // CSS hook
    setTimeout(() => {
      btn.classList.remove('clicked');
      btn.classList.remove('active');
    }, 150);
  }
}

// --- SETUP EVENT LISTENERS & INITIALIZATION ---
function setupEventListeners() {
  // Keypad keys click handler
  const keypad = document.querySelector('.keypad-container');
  keypad.addEventListener('click', (e) => {
    const btn = e.target.closest('.key-btn');
    if (!btn) return;

    // Trigger visual ripple effect
    btn.classList.remove('clicked');
    void btn.offsetWidth; // Trigger reflow
    btn.classList.add('clicked');
    setTimeout(() => btn.classList.remove('clicked'), 300);

    // Parse key operations
    const val = btn.getAttribute('data-val');
    const action = btn.getAttribute('data-action');

    if (val) {
      inputChar(val);
    } else if (action) {
      if (action === 'clear-all') {
        handleAllClear();
      } else if (action === 'clear-entry') {
        handleClearEntry();
      } else if (action === 'backspace') {
        handleBackspace();
      } else if (action === 'negate') {
        handleNegation();
      } else if (action === 'evaluate') {
        handleEvaluate();
      } else {
        handleAction(action);
      }
    }
  });

  // Memory Keys click handler
  const memPanel = document.querySelector('.memory-panel');
  memPanel.addEventListener('click', (e) => {
    const btn = e.target.closest('.mem-btn');
    if (!btn) return;
    handleMemory(btn.getAttribute('data-op'));
  });

  // Control Panel Header Buttons
  angleToggleBtn.addEventListener('click', toggleAngleMode);
  soundToggleBtn.addEventListener('click', toggleSound);
  themeToggleBtn.addEventListener('click', toggleTheme);
  historyToggleBtn.addEventListener('click', openHistoryDrawer);
  closeHistoryBtn.addEventListener('click', closeHistoryDrawer);
  clearHistoryBtn.addEventListener('click', clearHistory);
  copyBtn.addEventListener('click', copyToClipboard);
}

// Run app init
document.addEventListener('DOMContentLoaded', () => {
  initSavedSettings();
  setupEventListeners();
  setupMobileTabs();
  initKeyboardMapping();
  updateDisplay();
});
