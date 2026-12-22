"""Pure validation of observed metadata. No browser, authentication, or network calls."""
from __future__ import annotations
import re


def check_title_and_topics(expected_title: str, observed_title: str, caption: str, expected_topics: list[str]) -> dict:
    if not expected_title or len(expected_title) > 15 or any(not (c.isalnum() or c == ' ') for c in expected_title):
        raise ValueError('标题须1至15字且不含标点符号')
    if observed_title.strip() != expected_title.strip():
        raise ValueError('视频号短标题回读不一致')
    if len(expected_topics) > 5 or len(set(expected_topics)) != len(expected_topics):
        raise ValueError('话题最多5个且不能重复')
    clean = caption.replace('\u200b', '').replace('\ufeff', '')
    actual = re.findall(r'#([^\s#]+)', clean)
    if len(actual) != len(expected_topics) or sorted(actual) != sorted(expected_topics):
        raise ValueError(f'视频号话题回读不一致 期望{expected_topics} 实际{actual}')
    return {'title': observed_title.strip(), 'topics': actual, 'caption': clean, 'fields_verified': True}


def check_cover_snapshot(before: list[str], after: list[str], *, dialog_hidden: bool) -> list[str]:
    if not dialog_hidden:
        raise ValueError('封面弹窗未保存关闭')
    observed = sorted(set(x for x in after if x))
    if not observed:
        raise ValueError('封面预览没有加载成功')
    if observed == sorted(set(x for x in before if x)):
        raise ValueError('封面预览未变化 无法证明指定图片已保存')
    return observed
