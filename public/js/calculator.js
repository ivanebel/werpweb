'use strict';

(function () {
  const panel = document.querySelector('[data-calculator]');
  const toggle = document.querySelector('[data-calculator-toggle]');
  if (!panel || !toggle) return;

  const display = panel.querySelector('[data-calculator-display]');
  const expression = panel.querySelector('[data-calculator-expression]');
  const dragHandle = panel.querySelector('[data-calculator-drag]');
  const closeButton = panel.querySelector('[data-calculator-close]');
  const POSITION_KEY = 'werp-calculator-position';

  const OPERATOR_SYMBOLS = Object.freeze({
    '+': '+',
    '-': '\u2212',
    '*': '\u00d7',
    '/': '\u00f7',
  });

  let current = '0';
  let accumulator = null;
  let pendingOperator = null;
  let waitingForOperand = false;
  let justEvaluated = false;
  let lastOperator = null;
  let lastOperand = null;
  let expressionText = '';

  let hasPosition = false;
  let dragState = null;

  function numberFromRaw(raw) {
    const value = Number(raw);
    return Number.isFinite(value) ? value : 0;
  }

  function roundedNumber(value) {
    if (!Number.isFinite(value)) return null;
    const normalized = Object.is(value, -0) ? 0 : value;
    const rounded = Number.parseFloat(normalized.toPrecision(12));
    return Number.isFinite(rounded) ? rounded : normalized;
  }

  function rawFromNumber(value) {
    const rounded = roundedNumber(value);
    if (rounded === null) return 'Error';
    if (Number.isInteger(rounded)) return String(rounded);
    let text = String(rounded);
    if (/e/i.test(text)) {
      text = rounded.toFixed(12).replace(/0+$/, '').replace(/\.$/, '');
    }
    return text;
  }

  function formatNumberText(raw) {
    if (raw === 'Error') return raw;
    if (!raw || raw === '-') return raw === '-' ? '-' : '0';
    if (/e/i.test(raw)) return String(raw).replace('.', ',');
    const negative = raw.startsWith('-');
    const unsigned = negative ? raw.slice(1) : raw;
    const parts = unsigned.split('.');
    const integerPart = (parts[0] || '0').replace(/^0+(?=\d)/, '');
    const grouped = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    const text = parts.length > 1 ? `${grouped},${parts[1]}` : grouped;
    return `${negative ? '-' : ''}${text}`;
  }

  function render() {
    const text = current === 'Error' ? 'Error' : formatNumberText(current);
    display.textContent = text;
    display.style.fontSize = text.length > 15 ? '1.05rem' : text.length > 12 ? '1.3rem' : text.length > 9 ? '1.6rem' : '';
    expression.textContent = expressionText;
  }

  function clearAll() {
    current = '0';
    accumulator = null;
    pendingOperator = null;
    waitingForOperand = false;
    justEvaluated = false;
    lastOperator = null;
    lastOperand = null;
    expressionText = '';
    render();
  }

  function setError() {
    current = 'Error';
    accumulator = null;
    pendingOperator = null;
    waitingForOperand = false;
    justEvaluated = false;
    lastOperator = null;
    lastOperand = null;
    expressionText = '';
    render();
  }

  function inputDigit(digit) {
    if (current === 'Error') clearAll();
    if (justEvaluated) {
      accumulator = null;
      pendingOperator = null;
      lastOperator = null;
      lastOperand = null;
      expressionText = '';
      current = digit;
      justEvaluated = false;
      waitingForOperand = false;
    } else if (waitingForOperand) {
      current = digit;
      waitingForOperand = false;
    } else if (current === '0') {
      current = digit;
    } else if (current === '-0') {
      current = `-${digit}`;
    } else if (current.replace(/[-.]/g, '').length < 15) {
      current += digit;
    }
    render();
  }

  function inputDecimal() {
    if (current === 'Error') clearAll();
    if (justEvaluated) {
      accumulator = null;
      pendingOperator = null;
      lastOperator = null;
      lastOperand = null;
      expressionText = '';
      current = '0.';
      justEvaluated = false;
      waitingForOperand = false;
    } else if (waitingForOperand) {
      current = '0.';
      waitingForOperand = false;
    } else if (!current.includes('.')) {
      current += '.';
    }
    render();
  }

  function backspace() {
    if (current === 'Error') {
      clearAll();
      return;
    }
    if (waitingForOperand) return;
    if (justEvaluated) {
      justEvaluated = false;
      lastOperator = null;
      lastOperand = null;
      expressionText = '';
    }
    if (current.length <= 1 || (current.length === 2 && current.startsWith('-'))) {
      current = '0';
    } else {
      current = current.slice(0, -1);
    }
    if (current === '-') current = '0';
    render();
  }

  function toggleSign() {
    if (current === 'Error' || waitingForOperand || current === '0') return;
    current = current.startsWith('-') ? current.slice(1) : `-${current}`;
    render();
  }

  function applyPercent() {
    if (current === 'Error' || waitingForOperand) return;
    const value = numberFromRaw(current);
    if (pendingOperator === '+' || pendingOperator === '-') {
      const base = accumulator !== null ? accumulator : 0;
      current = rawFromNumber((base * value) / 100);
    } else {
      current = rawFromNumber(value / 100);
    }
    waitingForOperand = false;
    justEvaluated = false;
    render();
  }

  function performOperation(left, operator, right) {
    let result;
    switch (operator) {
      case '+':
        result = left + right;
        break;
      case '-':
        result = left - right;
        break;
      case '*':
        result = left * right;
        break;
      case '/':
        if (right === 0) return null;
        result = left / right;
        break;
      default:
        return null;
    }
    return roundedNumber(result);
  }

  function setOperator(operator) {
    if (current === 'Error' || !OPERATOR_SYMBOLS[operator]) return;

    if (justEvaluated) {
      accumulator = numberFromRaw(current);
      pendingOperator = operator;
      waitingForOperand = true;
      justEvaluated = false;
      lastOperator = null;
      lastOperand = null;
      expressionText = `${formatNumberText(current)} ${OPERATOR_SYMBOLS[operator]}`;
      render();
      return;
    }

    if (pendingOperator && waitingForOperand) {
      pendingOperator = operator;
      expressionText = `${formatNumberText(rawFromNumber(accumulator))} ${OPERATOR_SYMBOLS[operator]}`;
      render();
      return;
    }

    const value = numberFromRaw(current);
    if (pendingOperator !== null && accumulator !== null) {
      const result = performOperation(accumulator, pendingOperator, value);
      if (result === null) {
        setError();
        return;
      }
      accumulator = result;
      current = rawFromNumber(result);
    } else {
      accumulator = value;
    }

    pendingOperator = operator;
    waitingForOperand = true;
    expressionText = `${formatNumberText(rawFromNumber(accumulator))} ${OPERATOR_SYMBOLS[operator]}`;
    render();
  }

  function equals() {
    if (current === 'Error') return;

    if (pendingOperator !== null && accumulator !== null) {
      const left = accumulator;
      const operator = pendingOperator;
      const right = numberFromRaw(current);
      const result = performOperation(left, operator, right);
      if (result === null) {
        setError();
        return;
      }
      expressionText = `${formatNumberText(rawFromNumber(left))} ${OPERATOR_SYMBOLS[operator]} ${formatNumberText(rawFromNumber(right))} =`;
      current = rawFromNumber(result);
      accumulator = null;
      pendingOperator = null;
      waitingForOperand = false;
      justEvaluated = true;
      lastOperator = operator;
      lastOperand = right;
      render();
      return;
    }

    if (lastOperator && lastOperand !== null) {
      const left = numberFromRaw(current);
      const result = performOperation(left, lastOperator, lastOperand);
      if (result === null) {
        setError();
        return;
      }
      expressionText = `${formatNumberText(rawFromNumber(left))} ${OPERATOR_SYMBOLS[lastOperator]} ${formatNumberText(rawFromNumber(lastOperand))} =`;
      current = rawFromNumber(result);
      justEvaluated = true;
      render();
      return;
    }

    expressionText = `${formatNumberText(current)} =`;
    justEvaluated = true;
    render();
  }

  function handleAction(action, value) {
    switch (action) {
      case 'digit':
        inputDigit(String(value));
        break;
      case 'decimal':
        inputDecimal();
        break;
      case 'operator':
        setOperator(String(value));
        break;
      case 'percent':
        applyPercent();
        break;
      case 'negate':
        toggleSign();
        break;
      case 'backspace':
        backspace();
        break;
      case 'clear':
        clearAll();
        break;
      case 'equals':
        equals();
        break;
      default:
        break;
    }
  }

  panel.addEventListener('click', (event) => {
    const button = event.target.closest('[data-calc-action]');
    if (!button) return;
    event.preventDefault();
    handleAction(button.dataset.calcAction, button.dataset.calcValue);
  });

  // Positioning and dragging -------------------------------------------------
  function clampPosition(left, top) {
    const margin = 8;
    const rect = panel.getBoundingClientRect();
    const width = rect.width || 300;
    const height = rect.height || 380;
    const maxLeft = Math.max(margin, window.innerWidth - width - margin);
    const maxTop = Math.max(margin, window.innerHeight - height - margin);
    return {
      left: Math.min(Math.max(left, margin), maxLeft),
      top: Math.min(Math.max(top, margin), maxTop),
    };
  }

  function setPosition(left, top) {
    const clamped = clampPosition(left, top);
    panel.style.left = `${Math.round(clamped.left)}px`;
    panel.style.top = `${Math.round(clamped.top)}px`;
    panel.style.right = 'auto';
    return clamped;
  }

  function restorePosition() {
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(POSITION_KEY) || 'null');
    } catch (error) {
      saved = null;
    }
    if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
      setPosition(saved.left, saved.top);
    } else {
      const rect = panel.getBoundingClientRect();
      const width = rect.width || 300;
      setPosition(window.innerWidth - width - 24, 84);
    }
  }

  function savePosition() {
    const rect = panel.getBoundingClientRect();
    try {
      localStorage.setItem(POSITION_KEY, JSON.stringify({
        left: Math.round(rect.left),
        top: Math.round(rect.top),
      }));
    } catch (error) {
      /* localStorage may be unavailable */
    }
  }

  function onPointerDown(event) {
    if (event.button !== undefined && event.button !== 0) return;
    if (event.target.closest('button, a')) return;
    const rect = panel.getBoundingClientRect();
    dragState = {
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
    };
    panel.classList.add('is-dragging');
    if (dragHandle.setPointerCapture && event.pointerId !== undefined) {
      try {
        dragHandle.setPointerCapture(event.pointerId);
      } catch (error) {
        /* ignore */
      }
    }
    event.preventDefault();
  }

  function onPointerMove(event) {
    if (!dragState || (event.pointerId !== undefined && event.pointerId !== dragState.pointerId)) return;
    setPosition(event.clientX - dragState.offsetX, event.clientY - dragState.offsetY);
    event.preventDefault();
  }

  function onPointerUp(event) {
    if (!dragState || (event.pointerId !== undefined && event.pointerId !== dragState.pointerId)) return;
    dragState = null;
    panel.classList.remove('is-dragging');
    savePosition();
  }

  dragHandle.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);

  window.addEventListener('resize', () => {
    if (panel.classList.contains('hidden')) return;
    const rect = panel.getBoundingClientRect();
    setPosition(rect.left, rect.top);
  });

  // Open / close -------------------------------------------------------------
  function openPanel() {
    panel.classList.remove('hidden');
    toggle.setAttribute('aria-expanded', 'true');
    if (!hasPosition) {
      restorePosition();
      hasPosition = true;
    } else {
      const rect = panel.getBoundingClientRect();
      setPosition(rect.left, rect.top);
    }
    panel.focus({ preventScroll: true });
  }

  function closePanel() {
    panel.classList.add('hidden');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.focus({ preventScroll: true });
  }

  toggle.addEventListener('click', () => {
    if (panel.classList.contains('hidden')) openPanel();
    else closePanel();
  });

  if (closeButton) {
    closeButton.addEventListener('click', (event) => {
      event.preventDefault();
      closePanel();
    });
  }

  // Keyboard support ---------------------------------------------------------
  document.addEventListener('keydown', (event) => {
    if (panel.classList.contains('hidden')) return;

    // On Windows AltGr is reported as Ctrl+Alt while producing a normal
    // printable character (for example * or / on some keyboard layouts).
    const isAltGr = event.ctrlKey && event.altKey && !event.metaKey;
    if ((event.ctrlKey || event.metaKey || event.altKey) && !isAltGr) return;

    const target = event.target instanceof Element ? event.target : document.activeElement;
    if (target && target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (target && target.closest('a, button') && !target.closest('[data-calculator]')) return;

    const key = event.key || '';
    const code = event.code || '';
    let handled = true;
    if (/^[0-9]$/.test(key) || /^Numpad[0-9]$/.test(code)) {
      inputDigit(/^[0-9]$/.test(key) ? key : code.slice(-1));
    } else if (key === '.' || key === ',' || code === 'NumpadDecimal') {
      inputDecimal();
    } else if (key === '+' || code === 'NumpadAdd') {
      setOperator('+');
    } else if (key === '-' || key === '\u2212' || code === 'NumpadSubtract') {
      setOperator('-');
    } else if (key === '*' || key === '\u00d7' || key.toLowerCase() === 'x' || code === 'NumpadMultiply') {
      setOperator('*');
    } else if (key === '/' || key === '\u00f7' || code === 'NumpadDivide') {
      setOperator('/');
    } else if (key === '%') {
      applyPercent();
    } else if (key === 'Enter' || key === '=' || code === 'NumpadEnter') {
      equals();
    } else if (key === 'Backspace') {
      backspace();
    } else if (key === 'Delete' || (!isAltGr && key.toLowerCase() === 'c')) {
      clearAll();
    } else if (key === 'Escape') {
      closePanel();
    } else {
      handled = false;
    }

    if (handled) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  });

  clearAll();
})();
