/**
 * Client UI dictionaries for the weather mini program.
 *
 * Every product-visible string in the browser half comes from here through `t`.
 * Keys are flat and dotted (`'error.cityNotFound'`), because the Client locale
 * service resolves `t(key)` as a literal key lookup and does not walk nested paths.
 * Unit symbols live here too, because a unit is interface text, not provider data.
 * @module test-dsh-program/client/locales
 */

/** Locale namespace owning this mini program's copy. */
export const LOCALE_NS = 'testDshProgramWeather'

export const en = {
  app: 'Weather',
  title: 'Current weather',
  cityLabel: 'City',
  cityPlaceholder: 'City name',
  submit: 'Check weather',
  loading: 'Checking the weather',
  retry: 'Retry',
  empty: 'Enter a city name to see its current weather.',
  temperature: 'Temperature',
  feelsLike: 'Feels like',
  humidity: 'Humidity',
  wind: 'Wind',
  updated: 'Updated',
  cached: 'Cached reading',
  live: 'Live reading',
  'units.celsius': '°C',
  'units.fahrenheit': '°F',
  'windUnits.metric': 'm/s',
  'windUnits.imperial': 'mph',
  'error.missingApiKey': 'No weather provider key is configured on the Host',
  'error.invalidCity': 'Enter a city name',
  'error.invalidApiKey': 'The weather provider rejected the configured key',
  'error.cityNotFound': 'No weather data for that city',
  'error.rateLimited': 'The weather provider is rate limiting requests. Try again later',
  'error.upstreamTimeout': 'The weather request timed out',
  'error.upstreamUnavailable': 'The weather service is unavailable',
  'error.upstreamError': 'The weather request failed',
  'error.invalidResponse': 'The weather service returned an unreadable response',
  'error.forbidden': 'Weather reads are not allowed from this connection',
  'error.methodNotAllowed': 'This request method is not supported',
  'error.network': 'Cannot reach the Host engine',
  'error.unknown': 'Something went wrong',
}

export const zh = {
  app: '天气',
  title: '当前天气',
  cityLabel: '城市',
  cityPlaceholder: '城市名称',
  submit: '查询天气',
  loading: '正在查询天气',
  retry: '重试',
  empty: '输入城市名称以查看当前天气。',
  temperature: '温度',
  feelsLike: '体感温度',
  humidity: '湿度',
  wind: '风速',
  updated: '更新时间',
  cached: '缓存结果',
  live: '实时结果',
  'units.celsius': '°C',
  'units.fahrenheit': '°F',
  'windUnits.metric': 'm/s',
  'windUnits.imperial': 'mph',
  'error.missingApiKey': 'Host 尚未配置天气服务密钥',
  'error.invalidCity': '请输入城市名称',
  'error.invalidApiKey': '天气服务拒绝了已配置的密钥',
  'error.cityNotFound': '未找到该城市的天气数据',
  'error.rateLimited': '天气服务请求过于频繁，请稍后重试',
  'error.upstreamTimeout': '天气请求超时',
  'error.upstreamUnavailable': '天气服务暂时不可用',
  'error.upstreamError': '天气请求失败',
  'error.invalidResponse': '天气服务返回了无法解析的结果',
  'error.forbidden': '当前连接不允许查询天气',
  'error.methodNotAllowed': '不支持该请求方法',
  'error.network': '无法连接到 Host 引擎',
  'error.unknown': '发生未知错误',
}
