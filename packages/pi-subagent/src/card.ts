/** 通知卡片包装：基于内置 UI 卡片的图标与颜色适配。 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import {
	type BodyComponent,
	type CardConfig,
	cardShell,
	contentRow,
	renderCard as renderCardUi,
} from "./ui/card.ts";

export type { CardBody } from "./ui/card.ts";

export function renderNotificationCard(config: CardConfig, theme: Theme): BodyComponent {
	return cardShell(theme, "customMessageBg", renderCardUi(config, theme));
}

export function renderNoDetailsCard(theme: Theme): BodyComponent {
	return cardShell(theme, "customMessageBg", contentRow(theme.fg("dim", "(no details)")));
}
