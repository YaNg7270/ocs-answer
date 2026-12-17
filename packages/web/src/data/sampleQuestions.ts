export interface SampleQuestion {
  id: string;
  label: string;
  type: 'single' | 'multiple' | 'judgement' | 'completion';
  title: string;
  options: string;
}

export const PLAYGROUND_SAMPLES: SampleQuestion[] = [
  {
    id: 'single-marx',
    label: '马原单选',
    type: 'single',
    title: '马克思主义最鲜明的政治立场是（ ）。',
    options: [
      'A. 致力于实现以劳动人民为主体的最广大人民的根本利益',
      'B. 一切从实际出发，理论联系实际',
      'C. 坚持辩证唯物主义和历史唯物主义世界观',
      'D. 推动生产力的持续高速发展',
    ].join('\n'),
  },
  {
    id: 'multi-tcp',
    label: '计网多选',
    type: 'multiple',
    title: '下列关于传输控制协议（TCP）特性的描述中，正确的有（ ）。',
    options: [
      'A. 面向连接的传输层协议',
      'B. 提供可靠交付服务',
      'C. 无连接、尽最大努力交付',
      'D. 支持流量控制与拥塞控制',
    ].join('\n'),
  },
  {
    id: 'judge-math',
    label: '高数判断',
    type: 'judgement',
    title: '若函数 f(x) 在点 x0 处可导，则函数 f(x) 在点 x0 处一定连续。',
    options: '正确\n错误',
  },
  {
    id: 'fill-history',
    label: '近代史填空',
    type: 'completion',
    title: '中国近代史上第一个不平等条约是 1842 年清政府与英国签订的《______》。',
    options: '',
  },
];
