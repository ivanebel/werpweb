'use strict';

(function () {
  const form = document.querySelector('[data-payment-form]');
  if (!form) return;

  const direction = form.getAttribute('data-direction') || 'customer';
  const currency = form.getAttribute('data-currency') || 'USD';
  const locale = form.getAttribute('data-locale') || 'en-US';
  let money;
  try {
    money = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  } catch (error) {
    money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });
  }

  const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
  const number = (value) => {
    const parsed = Number(String(value === undefined || value === null ? '' : value).replace(/,/g, ''));
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const setSummary = (selector, value) => {
    const element = form.querySelector(selector);
    if (element) element.textContent = money.format(round2(value));
  };

  // ------------------------------------------------------------- party load
  const party = form.querySelector('[data-party-select]');
  if (party) {
    party.addEventListener('change', () => {
      const url = new URL(window.location.href);
      url.searchParams.set('type', direction);
      if (party.value) {
        url.searchParams.set('party_id', party.value);
      } else {
        url.searchParams.delete('party_id');
      }
      url.searchParams.delete('invoice_id');
      url.searchParams.delete('page');
      window.location.assign(url.toString());
    });
  }

  // ------------------------------------------------------------ invoice rows
  const invoiceChecks = Array.from(form.querySelectorAll('[data-invoice-check]'));

  function invoiceAmount(checkbox) {
    const row = checkbox.closest('tr');
    return row ? row.querySelector('[data-invoice-amount]') : null;
  }

  function syncInvoice(checkbox, initial) {
    const amount = invoiceAmount(checkbox);
    if (!amount) return;
    if (checkbox.checked) {
      amount.disabled = false;
      if (!initial || !amount.value || number(amount.value) === 0) {
        amount.value = amount.getAttribute('data-balance') || '';
      }
    } else {
      amount.disabled = true;
      if (!initial) amount.value = '';
    }
  }

  invoiceChecks.forEach((checkbox) => {
    syncInvoice(checkbox, true);
    checkbox.addEventListener('change', () => {
      syncInvoice(checkbox, false);
      refreshTotals();
    });
    const amount = invoiceAmount(checkbox);
    if (amount) amount.addEventListener('input', refreshTotals);
  });

  const applyAll = form.querySelector('[data-apply-all]');
  if (applyAll) {
    applyAll.addEventListener('click', () => {
      invoiceChecks.forEach((checkbox) => {
        checkbox.checked = true;
        const amount = invoiceAmount(checkbox);
        if (amount) {
          amount.disabled = false;
          amount.value = amount.getAttribute('data-balance') || '';
        }
      });
      refreshTotals();
    });
  }

  // ------------------------------------------------------------- method rows
  const methodRows = form.querySelector('[data-method-rows]');
  const methodTemplate = document.getElementById('method-row-template');
  const addMethod = form.querySelector('[data-add-method]');

  function syncCheckSelector(row) {
    const container = row.querySelector('[data-method-check]');
    if (!container) return;
    const methodSelect = row.querySelector('select[name="method_type[]"]');
    const checkSelect = row.querySelector('[data-method-check-select]');
    const visible = direction === 'supplier' && methodSelect && methodSelect.value === 'endorsed_check';
    container.classList.toggle('hidden', !visible);
    if (!visible && checkSelect) checkSelect.value = '';
  }

  function applySelectedCheck(row) {
    const select = row.querySelector('[data-method-check-select]');
    if (!select || !select.value) return;
    const option = select.selectedOptions[0];
    if (!option) return;
    const amount = row.querySelector('[data-method-amount]');
    if (amount && option.dataset.amount) amount.value = option.dataset.amount;
    const reference = row.querySelector('input[name="method_reference[]"]');
    if (reference) reference.value = option.dataset.reference || '';
    const bank = row.querySelector('input[name="method_bank[]"]');
    if (bank) bank.value = option.dataset.bank || '';
    const date = row.querySelector('input[name="method_date[]"]');
    if (date) {
      const match = String(option.dataset.date || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
      date.value = match ? `${match[3]}/${match[2]}/${match[1]}` : (option.dataset.date || '');
    }
    recalculate();
  }

  function bindMethodRow(row) {
    row.querySelectorAll('[data-method-amount]').forEach((input) => input.addEventListener('input', recalculate));
    const methodSelect = row.querySelector('select[name="method_type[]"]');
    if (methodSelect) {
      methodSelect.addEventListener('change', () => {
        syncCheckSelector(row);
        recalculate();
      });
    }
    const checkSelect = row.querySelector('[data-method-check-select]');
    if (checkSelect) checkSelect.addEventListener('change', () => applySelectedCheck(row));
    syncCheckSelector(row);

    const remove = row.querySelector('[data-remove-method]');
    if (!remove) return;
    remove.addEventListener('click', () => {
      const rows = methodRows.querySelectorAll('[data-method-row]');
      if (rows.length <= 1) {
        row.querySelectorAll('input').forEach((input) => {
          input.value = '';
        });
        const select = row.querySelector('select[name="method_type[]"]');
        if (select) select.value = 'cash';
        const check = row.querySelector('[data-method-check-select]');
        if (check) check.value = '';
        syncCheckSelector(row);
      } else {
        row.remove();
      }
      recalculate();
    });
  }

  if (methodRows) {
    methodRows.querySelectorAll('[data-method-row]').forEach(bindMethodRow);
  }
  if (addMethod && methodRows && methodTemplate) {
    addMethod.addEventListener('click', () => {
      const row = methodTemplate.content.firstElementChild.cloneNode(true);
      methodRows.appendChild(row);
      bindMethodRow(row);
      recalculate();
      const amount = row.querySelector('[data-method-amount]');
      if (amount) amount.focus();
    });
  }

  // --------------------------------------------------------- adjustment rows
  const adjustmentRows = form.querySelector('[data-adjustment-rows]');
  const adjustmentTemplate = document.getElementById('adjustment-row-template');
  const addAdjustment = form.querySelector('[data-add-adjustment]');

  function removeAdjustmentPlaceholder() {
    if (!adjustmentRows) return;
    const placeholder = adjustmentRows.querySelector('[data-adjustment-empty]');
    if (placeholder) placeholder.remove();
  }

  function syncAdjustmentJurisdiction(row) {
    const taxType = row.querySelector('[data-adjustment-tax-type]');
    const wrap = row.querySelector('[data-adjustment-jurisdiction-wrap]');
    const jurisdiction = row.querySelector('[data-adjustment-jurisdiction]');
    if (!taxType || !jurisdiction) return;
    const needsJurisdiction = taxType.value === 'iibb';
    if (wrap) wrap.classList.toggle('hidden', !needsJurisdiction);
    if (!needsJurisdiction) jurisdiction.value = '';
  }

  function syncAdjustmentClassification(row) {
    const kind = row.querySelector('select[name="adjustment_kind[]"]');
    const block = row.querySelector('[data-adjustment-classification]');
    if (!block) return;
    const isWithholding = Boolean(kind && kind.value === 'withholding');
    block.classList.toggle('hidden', !isWithholding);
    if (isWithholding) syncAdjustmentJurisdiction(row);
  }

  function applyAdjustmentConcept(row) {
    const concept = row.querySelector('[data-adjustment-tax-levy]');
    if (!concept) return;
    const option = concept.selectedOptions[0];
    const amount = row.querySelector('[data-adjustment-amount]');
    if (amount) amount.dataset.manual = 'false';
    if (!option || !option.value) {
      syncAdjustmentClassification(row);
      refreshTotals();
      return;
    }
    const taxType = row.querySelector('[data-adjustment-tax-type]');
    const jurisdiction = row.querySelector('[data-adjustment-jurisdiction]');
    const percentage = row.querySelector('[data-adjustment-percentage]');
    if (taxType && option.dataset.taxType) taxType.value = option.dataset.taxType;
    if (jurisdiction && option.dataset.jurisdictionId) {
      jurisdiction.value = option.dataset.jurisdictionId;
    }
    if (
      percentage
      && option.dataset.defaultPercentage !== undefined
      && (!percentage.value || number(percentage.value) === 0)
    ) {
      percentage.value = option.dataset.defaultPercentage;
    }
    syncAdjustmentClassification(row);
    refreshTotals();
  }

  function bindAdjustmentRow(row) {
    const amount = row.querySelector('[data-adjustment-amount]');
    if (amount) {
      if (amount.value) amount.dataset.manual = 'true';
      amount.addEventListener('input', () => {
        amount.dataset.manual = 'true';
        recalculate();
      });
    }
    const kind = row.querySelector('select[name="adjustment_kind[]"]');
    if (kind) {
      kind.addEventListener('change', () => {
        syncAdjustmentClassification(row);
        refreshTotals();
      });
    }
    const concept = row.querySelector('[data-adjustment-tax-levy]');
    if (concept) concept.addEventListener('change', () => applyAdjustmentConcept(row));
    const taxType = row.querySelector('[data-adjustment-tax-type]');
    if (taxType) taxType.addEventListener('change', () => syncAdjustmentJurisdiction(row));
    const percentage = row.querySelector('[data-adjustment-percentage]');
    if (percentage) {
      percentage.addEventListener('input', () => {
        if (amount) amount.dataset.manual = 'false';
        refreshTotals();
      });
    }
    const recalc = row.querySelector('[data-recalc-withholding]');
    if (recalc) {
      recalc.addEventListener('click', () => {
        if (amount) amount.dataset.manual = 'false';
        refreshTotals();
      });
    }
    syncAdjustmentClassification(row);

    const remove = row.querySelector('[data-remove-adjustment]');
    if (!remove) return;
    remove.addEventListener('click', () => {
      row.remove();
      refreshTotals();
    });
  }

  if (adjustmentRows) {
    adjustmentRows.querySelectorAll('[data-adjustment-row]').forEach(bindAdjustmentRow);
  }
  if (addAdjustment && adjustmentRows && adjustmentTemplate) {
    addAdjustment.addEventListener('click', () => {
      removeAdjustmentPlaceholder();
      const row = adjustmentTemplate.content.firstElementChild.cloneNode(true);
      adjustmentRows.appendChild(row);
      bindAdjustmentRow(row);
      refreshTotals();
      const amount = row.querySelector('[data-adjustment-amount]');
      if (amount) amount.focus();
    });
  }

  // ---------------------------------------------------------------- summary
  function sumInputs(selector, scope) {
    return round2(
      Array.from((scope || form).querySelectorAll(selector)).reduce((total, input) => total + number(input.value), 0),
    );
  }

  function adjustmentTotal(kind) {
    if (!adjustmentRows) return 0;
    return round2(
      Array.from(adjustmentRows.querySelectorAll('[data-adjustment-row]')).reduce((total, row) => {
        const select = row.querySelector('select[name="adjustment_kind[]"]');
        if (!select || select.value !== kind) return total;
        const amount = row.querySelector('[data-adjustment-amount]');
        return total + (amount ? number(amount.value) : 0);
      }, 0),
    );
  }

  function withholdingBase() {
    return round2(
      invoiceChecks.reduce((total, checkbox) => {
        if (!checkbox.checked) return total;
        const row = checkbox.closest('[data-invoice-row]');
        const amount = invoiceAmount(checkbox);
        if (!row || !amount) return total;
        const invoiceTotal = number(row.dataset.invoiceTotal);
        const netBase = number(row.dataset.netBase);
        const applied = Math.min(number(amount.value), invoiceTotal);
        if (invoiceTotal <= 0 || applied <= 0) return total;
        return total + (netBase * applied / invoiceTotal);
      }, 0),
    );
  }

  function updateWithholdingAmounts() {
    if (!adjustmentRows) return;
    const base = withholdingBase();
    adjustmentRows.querySelectorAll('[data-adjustment-row]').forEach((row) => {
      const kind = row.querySelector('select[name="adjustment_kind[]"]');
      const note = row.querySelector('[data-adjustment-base-note]');
      const amount = row.querySelector('[data-adjustment-amount]');
      const percentage = row.querySelector('[data-adjustment-percentage]');
      if (!kind || kind.value !== 'withholding') {
        if (note) note.textContent = '';
        return;
      }
      const pct = percentage ? number(percentage.value) : 0;
      const suggested = round2(base * pct / 100);
      if (note) {
        note.textContent = pct > 0
          ? `Base: ${money.format(base)} · ${pct.toFixed(2)}% = ${money.format(suggested)}`
          : `Base: ${money.format(base)}`;
      }
      if (amount && amount.dataset.manual !== 'true') {
        amount.value = suggested > 0 ? suggested.toFixed(2) : '';
      }
    });
  }

  function refreshTotals() {
    updateWithholdingAmounts();
    recalculate();
  }

  function recalculate() {
    const methodTotal = methodRows ? sumInputs('[data-method-amount]', methodRows) : 0;
    const creditTotal = adjustmentTotal('credit_note');
    const debitTotal = adjustmentTotal('debit_note');
    const withholdingTotal = adjustmentTotal('withholding');
    const sourceTotal = round2(methodTotal + creditTotal + withholdingTotal);
    const appliedTotal = invoiceChecks.reduce((total, checkbox) => {
      if (!checkbox.checked) return total;
      const amount = invoiceAmount(checkbox);
      return total + (amount ? number(amount.value) : 0);
    }, 0);
    const unapplied = round2(sourceTotal - appliedTotal - debitTotal);

    setSummary('[data-summary-method]', methodTotal);
    setSummary('[data-summary-credit]', creditTotal);
    setSummary('[data-summary-debit]', debitTotal);
    setSummary('[data-summary-withholding]', withholdingTotal);
    setSummary('[data-summary-source]', sourceTotal);
    setSummary('[data-summary-applied]', appliedTotal);
    setSummary('[data-summary-unapplied]', unapplied);

    const unappliedElement = form.querySelector('[data-summary-unapplied]');
    if (unappliedElement) {
      unappliedElement.classList.toggle('text-error-600', unapplied < 0);
      unappliedElement.classList.toggle('dark:text-error-400', unapplied < 0);
    }
  }

  refreshTotals();
})();
