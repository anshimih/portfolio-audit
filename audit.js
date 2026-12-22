// Запуск: node audit.js <папка или URL>

// Подключаем библиотеки
const fs = require('fs');                  // чтение файлов (встроена в Node.js)
const path = require('path');              // пути к файлам (встроена в Node.js)
const cheerio = require('cheerio');        // разбирает HTML
const postcss = require('postcss');        // разбирает CSS
const contrast = require('wcag-contrast'); // считает контраст цветов
const { aria } = require('aria-query');    // список настоящих атрибутов aria-*

let problems = 0; // сколько проблем нашли
let total = 0;    // сколько проверок сделали

// Одна проверка: если ok = true, всё хорошо
function check(ok, title, advice) {
    total++;
    if (ok) {
        console.log('  [OK]     ' + title);
    } else {
        problems++;
        console.log('  [ОШИБКА] ' + title + ': ' + advice);
    }
}

// Это адрес в интернете?
const isUrl = (text) => /^https?:\/\//i.test(text);

// Получаем содержимое файла: из интернета или из папки
async function getFile(link, base) {
    if (isUrl(base) || isUrl(link)) {
        // в режиме папки чужие файлы из интернета не скачиваем
        if (!isUrl(base)) return null;
        const response = await fetch(new URL(link, base));
        if (!response.ok) throw new Error('ответ сервера ' + response.status);
        return Buffer.from(await response.arrayBuffer());
    }
    const clean = link.split('?')[0].split('#')[0]; // убираем ?v=2
    return fs.readFileSync(path.join(base, decodeURIComponent(clean)));
}

// ---------- SEO ----------
function checkSeo($) {
    console.log('\nSEO');
    const title = $('title').text().trim();
    check(title.length >= 10 && title.length <= 60, '<title>', 'нужно от 10 до 60 символов');

    const description = ($('meta[name="description"]').attr('content') || '').trim();
    check(description.length >= 50 && description.length <= 160, 'meta description', 'нужно от 50 до 160 символов');

    check($('h1').length === 1, 'Заголовок h1', 'должен быть ровно один, найдено ' + $('h1').length);

    const noAlt = $('img:not([alt])').length;
    check(noAlt === 0, 'alt у картинок', 'нет alt у ' + noAlt + ' шт.');

    for (const name of ['og:title', 'og:description', 'og:image']) {
        check($(`meta[property="${name}"]`).length > 0, 'Open Graph ' + name, 'тег не найден');
    }
}

// ---------- Доступность ----------
function checkAccessibility($, css) {
    console.log('\nДОСТУПНОСТЬ');
    check(Boolean($('html').attr('lang')), 'Язык страницы (lang)', 'добавьте <html lang="ru">');

    // Ищем атрибуты aria-*, которых не существует (например, опечатки)
    const wrong = [];
    $('*').each((i, element) => {
        for (const name in element.attribs) {
            if (name.startsWith('aria-') && !aria.has(name)) wrong.push(name);
        }
    });
    check(wrong.length === 0, 'Атрибуты aria-*', 'неизвестные: ' + wrong.join(', '));

    // Заголовки не должны перескакивать: после h1 идёт h2, а не h3
    let previous = 0;
    let skipped = 0;
    $('h1, h2, h3, h4, h5, h6').each((i, element) => {
        const level = Number(element.tagName[1]); // из "h2" берём 2
        if (level > previous + 1) skipped++;
        previous = level;
    });
    check(skipped === 0, 'Порядок заголовков', 'пропущено уровней: ' + skipped);

    checkContrast(css);
}

// Контраст: берём правила CSS, где заданы и цвет текста, и фон
function checkContrast(css) {
    const root = postcss.parse(css);

    // Запоминаем переменные из :root, например --text: #000
    const variables = {};
    root.walkRules(':root', (rule) => {
        rule.walkDecls((decl) => { variables[decl.prop] = decl.value; });
    });

    // Заменяем var(--text) на настоящий цвет
    const getColor = (value = '') => value.replace(/var\((--[\w-]+)\)/, (all, name) => variables[name]);
    const isHex = (color) => /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color);

    const bad = [];
    root.walkRules((rule) => {
        let text;
        let background;
        rule.walkDecls((decl) => {
            if (decl.prop === 'color') text = getColor(decl.value);
            if (decl.prop === 'background' || decl.prop === 'background-color') background = getColor(decl.value);
        });
        if (isHex(text) && isHex(background)) {
            const ratio = contrast.hex(text, background);
            // норма для обычного текста 4.5
            if (ratio < 4.5) bad.push(`${rule.selector} (${ratio.toFixed(2)})`);
        }
    });
    check(bad.length === 0, 'Контраст', 'меньше 4.5 у: ' + bad.join(', '));
}

// ---------- Производительность ----------
async function checkPerformance($, base, htmlSize) {
    console.log('\nПРОИЗВОДИТЕЛЬНОСТЬ');

    // Собираем все файлы, которые подключает страница
    const links = new Set(); // Set не хранит повторы
    $('img[src], script[src]').each((i, el) => { links.add($(el).attr('src')); });
    $('link[rel="stylesheet"], link[rel="icon"]').each((i, el) => { links.add($(el).attr('href')); });

    let totalSize = htmlSize;
    const heavy = [];
    const missing = [];
    let skipped = 0;

    for (const link of links) {
        if (link.startsWith('data:')) continue; // встроено в страницу
        try {
            const file = await getFile(link, base);
            if (file === null) { skipped++; continue; }
            totalSize += file.length;
            if (file.length > 300 * 1024) heavy.push(link);
        } catch (error) {
            missing.push(link);
        }
    }

    const requests = links.size + 1; // +1 это сама страница
    check(requests <= 30, `Число запросов (${requests})`, 'лучше не больше 30');
    check(missing.length === 0, 'Все файлы открываются', 'не открылись: ' + missing.join(', '));
    check(heavy.length === 0, 'Размер каждого файла', 'больше 300 КБ: ' + heavy.join(', '));
    check(totalSize <= 1024 * 1024, `Общий вес (${Math.round(totalSize / 1024)} КБ)`, 'лучше не больше 1 МБ');
    if (skipped > 0) console.log(`  (внешних файлов не измерено: ${skipped})`);
}

// ---------- Безопасность ----------
function checkSecurity($) {
    console.log('\nБЕЗОПАСНОСТЬ');
    let unsafe = 0;
    $('a[target="_blank"]').each((i, el) => {
        const rel = $(el).attr('rel') || '';
        if (!rel.includes('noopener') && !rel.includes('noreferrer')) unsafe++;
    });
    check(unsafe === 0, 'target="_blank"', 'без rel="noopener": ' + unsafe + ' шт.');

    const http = $('[href^="http://"], [src^="http://"], [action^="http://"]').length;
    check(http === 0, 'Ссылки http://', 'замените на https://, найдено ' + http);
}

// ---------- Главная часть ----------
async function main() {
    const target = process.argv[2]; // то, что написали после audit.js
    if (!target) {
        console.log('Напишите: node audit.js <папка или URL>');
        return;
    }

    // Загружаем HTML
    let html;
    let base = target;
    if (isUrl(target)) {
        const response = await fetch(target);
        if (!response.ok) throw new Error('ответ сервера ' + response.status);
        html = await response.text();
        base = response.url; // от него считаются пути к файлам
    } else {
        html = fs.readFileSync(path.join(target, 'index.html'), 'utf8');
    }
    const $ = cheerio.load(html); // теперь можно искать теги, как в CSS

    // Собираем все стили в одну строку
    let css = $('style').text();
    for (const el of $('link[rel="stylesheet"]').toArray()) {
        try {
            const file = await getFile($(el).attr('href'), base);
            if (file) css += '\n' + file.toString();
        } catch (error) {
            // отсутствующий файл покажет проверка производительности
        }
    }

    console.log('Проверяем: ' + target);
    checkSeo($);
    checkAccessibility($, css);
    await checkPerformance($, base, Buffer.byteLength(html));
    checkSecurity($);

    const score = Math.round((total - problems) / total * 100);
    console.log(`\nИТОГО: ${score}/100, проблем: ${problems} из ${total} проверок`);
}

main().catch((error) => console.log('Не получилось проверить: ' + error.message));
