import type { TodayCategory } from '../../../services/home/today-model';

export type HomeFilterState = {
  deferred: boolean;
  category: TodayCategory;
  pipelineReview: boolean;
  activity: '最近知识' | '操作日志' | '最近导入';
};

export const defaultHomeFilters: HomeFilterState = {
  deferred: false,
  category: 'all',
  pipelineReview: false,
  activity: '最近知识',
};
