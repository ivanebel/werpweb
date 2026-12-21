'use strict';

(function () {
  const dialog = document.getElementById('price-dialog');
  if (!dialog) return;

  const form = dialog.querySelector('[data-price-form]');
  const productLabel = dialog.querySelector('[data-price-product]');
  const returnInput = dialog.querySelector('[data-price-return]');
  const costGross = dialog.querySelector('[name="cost_gross_price"]');
  const costVat = dialog.querySelector('[name="cost_vat_rate"]');
  const costLevy = dialog.querySelector('[name="cost_levy_rate"]');
  const costNet = dialog.querySelector('[data-price-net="cost"]');
  const saleGross = dialog.querySelector('[name="sale_gross_price"]');
  const saleVat = dialog.querySelector('[name="sale_vat_rate"]');
  const saleNet = dialog.querySelector('[data-price-net="sale"]');
  let messages = {};
  try {
    messages = JSON.parse(document.body.getAttribute('data-i18n') || '{}');
  } catch (e) {
    messages = {};
  }
  const legacyLabel = messages.legacy || 'legacy';

  const num = (value) => {
    const parsed = Number(value || 0);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const round2 = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
  const setVatValue = (select, value) => {
    const str = num(value).toFixed(2);
    if (select.tagName === 'SELECT' && ![...select.options].some((option) => option.value === str)) {
      const option = document.createElement('option');
      option.value = str;
      option.textContent = `${str}% (${legacyLabel})`;
      select.appendChild(option);
    }
    select.value = str;
  };

  function recalc() {
    const grossCost = num(costGross.value);
    const vatCost = num(costVat.value);
    const levy = num(costLevy.value);
    costNet.value = round2(grossCost + (grossCost * vatCost) / 100 + (grossCost * levy) / 100).toFixed(2);

    const grossSale = num(saleGross.value);
    const vatSale = num(saleVat.value);
    saleNet.value = round2(grossSale + (grossSale * vatSale) / 100).toFixed(2);
  }

  function calculateGrossFromNet(kind) {
    if (kind === 'cost') {
      const net = Math.max(0, num(costNet.value));
      const factor = 1 + (num(costVat.value) + num(costLevy.value)) / 100;
      const gross = factor > 0 ? net / factor : net;
      costNet.value = round2(net).toFixed(2);
      costGross.value = round2(gross).toFixed(2);
      return;
    }
    const net = Math.max(0, num(saleNet.value));
    const factor = 1 + num(saleVat.value) / 100;
    const gross = factor > 0 ? net / factor : net;
    saleNet.value = round2(net).toFixed(2);
    saleGross.value = round2(gross).toFixed(2);
  }

  [costGross, costVat, costLevy, saleGross, saleVat].forEach((input) => {
    input.addEventListener('input', recalc);
    input.addEventListener('change', recalc);
  });

  dialog.querySelectorAll('[data-price-back]').forEach((button) => {
    button.addEventListener('click', () => calculateGrossFromNet(button.dataset.priceBack));
  });

  document.querySelectorAll('[data-price-open]').forEach((button) => {
    button.addEventListener('click', () => {
      form.action = `/products/${button.dataset.productId}/prices`;
      if (returnInput) returnInput.value = location.pathname + location.search;
      if (productLabel) productLabel.textContent = button.dataset.productName || '';

      costGross.value = num(button.dataset.costGross).toFixed(2);
      setVatValue(costVat, button.dataset.costVat);
      costLevy.value = num(button.dataset.costLevy).toFixed(2);
      saleGross.value = num(button.dataset.saleGross).toFixed(2);
      setVatValue(saleVat, button.dataset.saleVat);
      if (button.dataset.costNet !== undefined && button.dataset.saleNet !== undefined) {
        costNet.value = num(button.dataset.costNet).toFixed(2);
        saleNet.value = num(button.dataset.saleNet).toFixed(2);
      } else {
        recalc();
      }

      dialog.showModal();
      costGross.focus();
      costGross.select();
    });
  });

  dialog.querySelectorAll('[data-price-close]').forEach((button) => {
    button.addEventListener('click', () => dialog.close());
  });

  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
})();
