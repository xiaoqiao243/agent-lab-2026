/**
 * weather 工具：把「查天气」这类问题从不可靠的网页搜索，改成结构化 API。
 * 数据源：open-meteo（免费、免密钥、国内可直连）
 *   1) 地理编码：把城市中文名转成经纬度
 *   2) 天气预报：按经纬度拿当前实况 + 未来 7 天
 *
 * 存在的意义：演示 agent 的「复杂信息检索」能力——
 * 当网页搜索结果互相冲突时， agent 能主动改用结构化接口拿准确数据。
 */
import type { Tool } from '../types.js';

const GEO_API = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_API = 'https://api.open-meteo.com/v1/forecast';

/** WMO 天气代码 → 中文描述 */
const WMO: Record<number, string> = {
  0: '晴', 1: '晴间多云', 2: '多云', 3: '阴',
  45: '雾', 48: '冻雾', 51: '轻毛毛雨', 53: '毛毛雨', 55: '浓毛毛雨',
  61: '小雨', 63: '中雨', 65: '大雨', 71: '小雪', 73: '中雪', 75: '大雪',
  80: '阵雨', 81: '强阵雨', 82: '暴雨', 95: '雷阵雨', 96: '雷暴伴冰雹', 99: '强雷暴伴冰雹',
};
const wmoText = (code: number): string => WMO[code] ?? `天气码${code}`;

/** 从 API 返回的 ISO 时间里取日期/时间 */
const dateOf = (iso: string): string => (iso ?? '').slice(5, 10).replace('-', '/');
const timeOf = (iso: string): string => (iso ?? '').slice(11, 16);

interface GeoResult {
  name: string;
  latitude: number;
  longitude: number;
  country?: string;
  admin1?: string;
}

/** 兜底表：地理编码对某些简称查不到（如「湛江」查不到、「湛江市」才行），这里兜一手 */
const CITY_FALLBACK: Record<string, { name: string; latitude: number; longitude: number }> = {
  湛江: { name: '湛江市', latitude: 21.23391, longitude: 110.38749 },
  北京: { name: '北京市', latitude: 39.9075, longitude: 116.39723 },
  上海: { name: '上海市', latitude: 31.22222, longitude: 121.45806 },
  广州: { name: '广州市', latitude: 23.11667, longitude: 113.25 },
  深圳: { name: '深圳市', latitude: 22.54554, longitude: 114.0683 },
  杭州: { name: '杭州市', latitude: 30.29365, longitude: 120.16142 },
  南京: { name: '南京市', latitude: 32.06083, longitude: 118.79687 },
  成都: { name: '成都市', latitude: 30.66667, longitude: 104.06667 },
  武汉: { name: '武汉市', latitude: 30.58333, longitude: 114.26667 },
  西安: { name: '西安市', latitude: 34.25833, longitude: 108.92861 },
  重庆: { name: '重庆市', latitude: 29.56278, longitude: 106.55278 },
  长沙: { name: '长沙市', latitude: 28.22823, longitude: 112.93882 },
};

async function queryGeo(name: string): Promise<GeoResult | null> {
  const url = `${GEO_API}?name=${encodeURIComponent(name)}&count=1&language=zh&format=json`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!resp.ok) return null;
  const data = (await resp.json()) as { results?: GeoResult[] };
  return data.results?.[0] ?? null;
}

async function geocode(city: string): Promise<GeoResult> {
  // 依次尝试：原名 → 补「市」→ 兜底表
  let result = await queryGeo(city);
  if (!result) result = await queryGeo(`${city}市`);
  if (!result && CITY_FALLBACK[city]) {
    const f = CITY_FALLBACK[city];
    result = { name: f.name, latitude: f.latitude, longitude: f.longitude };
  }
  if (!result) throw new Error(`找不到城市「${city}」，换一个城市名试试`);
  return result;
}

async function forecast(lat: number, lon: number, days: number): Promise<string> {
  const params = [
    `latitude=${lat}`,
    `longitude=${lon}`,
    'current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_direction_10m',
    'daily=weather_code,temperature_2m_max,temperature_2m_min,wind_speed_10m_max',
    'timezone=Asia/Shanghai',
    `forecast_days=${Math.min(Math.max(days, 1), 7)}`,
  ].join('&');
  const resp = await fetch(`${FORECAST_API}?${params}`, { signal: AbortSignal.timeout(15000) });
  if (!resp.ok) throw new Error(`天气接口返回 ${resp.status}`);
  const d = (await resp.json()) as any;
  const c = d.current;
  const daily = d.daily;

  const lines: string[] = [];
  lines.push(`【${'weather-city'}】结构化天气数据（来源：open-meteo / 中国气象局数据）`);
  lines.push(`更新时间：${c.time.replace('T', ' ')}（北京时间）`);
  lines.push('');
  lines.push('当前实况：');
  lines.push(`- 气温：${c.temperature_2m}°C（体感 ${c.apparent_temperature}°C）`);
  lines.push(`- 天气：${wmoText(c.weather_code)}`);
  lines.push(`- 湿度：${c.relative_humidity_2m}%`);
  lines.push(`- 降水量：${c.precipitation} mm`);
  lines.push(`- 风速：${c.wind_speed_10m} km/h（风向 ${c.wind_direction_10m}°）`);
  lines.push('');
  lines.push(`未来 ${daily.time.length} 天：`);
  lines.push('| 日期 | 天气 | 最低 | 最高 | 最大风速 |');
  lines.push('|---|---|---|---|---|');
  for (let i = 0; i < daily.time.length; i++) {
    lines.push(
      `| ${dateOf(daily.time[i])} | ${wmoText(daily.weather_code[i])} | ` +
      `${daily.temperature_2m_min[i]}°C | ${daily.temperature_2m_max[i]}°C | ` +
      `${daily.wind_speed_10m_max[i]} km/h |`
    );
  }
  return lines.join('\n');
}

export const weatherTool: Tool = {
  schema: {
    type: 'function',
    function: {
      name: 'get_weather',
      description:
        '查询城市天气的结构化接口。当用户问「某城市天气/气温/未来几天天气」时优先使用，' +
        '返回当前实况和未来数日的天气表格，数据准确且带时间戳。' +
        '比网页搜索更可靠——网页天气数据常常互相冲突或过时。',
      parameters: {
        type: 'object',
        properties: {
          city: { type: 'string', description: '城市名，如「湛江」「北京」' },
          days: { type: 'number', description: '预报天数，1-7，默认 7' },
        },
        required: ['city'],
      },
    },
  },
  handler: async (args) => {
    const city = String(args.city ?? '').trim();
    if (!city) return '错误：city 不能为空';
    const days = Number(args.days ?? 7);
    try {
      const geo = await geocode(city);
      const report = await forecast(geo.latitude, geo.longitude, days);
      // 把占位符替换成真实城市名（ geography 结果里的官方中文名）
      return report.replace('weather-city', `${geo.name}${geo.admin1 ?? ''}`);
    } catch (err) {
      return `天气查询失败：${(err as Error).message}`;
    }
  },
};
